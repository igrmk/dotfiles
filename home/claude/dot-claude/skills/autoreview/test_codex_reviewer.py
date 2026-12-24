import importlib.machinery
import importlib.util
import json
import os
import select
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'codex-reviewer')

# A stand-in for Codex, which notes what it was given and plays the events of the file `plays`,
# where a number is a wait in seconds, `exit` ends it with a status,
# `close` closes its output for as many seconds before it goes on,
# and `deaf` has it ignore SIGTERM for as many seconds
CODEX = '''#!/usr/bin/env python3
import json, os, signal, subprocess, sys, time
here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, 'given'), 'a') as file:
    head = subprocess.run(['git', '-C', sys.argv[sys.argv.index('-C') + 1], 'rev-parse', 'HEAD'],
                          check=True, capture_output=True, text=True).stdout.strip()
    print(json.dumps({'args': sys.argv[1:], 'env': dict(os.environ), 'prompt': sys.stdin.read(),
                      'pid': os.getpid(), 'head': head, 'has_folder': os.path.isdir(os.environ['TMPDIR'])}), file=file)
for one in json.load(open(os.path.join(here, 'plays'))):
    if isinstance(one, (int, float)):
        time.sleep(one)
    elif 'exit' in one:
        print('a word on stderr', file=sys.stderr)
        sys.exit(one['exit'])
    elif 'close' in one:
        os.close(1)
        time.sleep(one['close'])
    elif 'deaf' in one:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        print(json.dumps({'type': 'thread.started', 'thread_id': 'T1'}), flush=True)
        time.sleep(one['deaf'])
    else:
        print(json.dumps(one), flush=True)
'''


def said(text):
    return {'type': 'item.completed', 'item': {'type': 'agent_message', 'text': text}}


def used(input, cached, output):
    return {'type': 'turn.completed', 'usage': {
        'input_tokens': input, 'cached_input_tokens': cached, 'output_tokens': output}}


THREAD = {'type': 'thread.started', 'thread_id': 'T1'}
GOOD = [THREAD, said('On it.'), said('Result for snapshot abc.\n\nNothing is left.'), used(100, 60, 7)]


def load():
    """Return the script as a module of its own."""
    loader = importlib.machinery.SourceFileLoader('codex_reviewer', SCRIPT)
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader('codex_reviewer', loader))
    loader.exec_module(module)
    return module


class CodexReviewerTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = os.path.realpath(folder.name)
        self.repo = f'{self.dir}/repo'
        self.reviews = f'{self.repo}/.claude/reviews'
        self.tree = f'{self.repo}/.claude/worktrees/r-1-rw-g'
        self.bin = f'{self.dir}/bin'
        for one in (self.reviews, self.bin):
            os.makedirs(one)
        with open(f'{self.bin}/codex', 'w') as file:
            file.write(CODEX)
        os.chmod(f'{self.bin}/codex', 0o755)
        self.git('init', '-q')
        self.first, self.second = self.commit('one'), self.commit('two')
        self.git('worktree', 'add', '-q', '--detach', self.tree, self.first)
        self.write('r-1.review', '# Review\n\n### G7. Seven\n\n### A9. Nine\n\n### G12. Twelve\n'
                   '\n### G\u0669\u0669. No number\n')
        self.set()
        self.plays(GOOD)

    def git(self, *args, where=None):
        return subprocess.run(
            ['git', '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-C', where or self.repo, *args],
            check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, text):
        with open(f'{self.repo}/file', 'w') as file:
            file.write(text)
        self.git('add', 'file')
        self.git('commit', '-q', '-m', text)
        return self.git('rev-parse', 'HEAD')

    def write(self, name, text):
        with open(f'{self.reviews}/{name}', 'w') as file:
            file.write(text)

    def set(self, **more):
        entry = {'name': 'rw-g', 'codex': True, 'model': 'gpt-x', 'effort': 'high',
                 'worktrees': {self.repo: self.tree}, **more}
        self.write('r-1.settings.json', json.dumps({'reviewers': [{'name': 'rw-a'}, entry]}))

    def plays(self, events):
        with open(f'{self.bin}/plays', 'w') as file:
            json.dump(events, file)

    def start(self, message, *args, name='rw-g', by=(sys.executable,)):
        env = {**os.environ, 'PATH': f'{self.bin}:{os.environ["PATH"]}', 'SECRET_TOKEN': 'hidden'}
        ran = subprocess.Popen(
            [*by, SCRIPT, *args, f'{self.reviews}/r-1.settings.json', name],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding='utf-8', env=env)
        ran.stdin.buffer.write(message if isinstance(message, bytes) else message.encode())
        ran.stdin.close()
        ran.stdin = None
        self.addCleanup(lambda: ran.poll() is None and ran.kill())
        return ran

    def run_on(self, message, *args, **more):
        ran = self.start(message, *args, **more)
        out, err = ran.communicate(timeout=60)
        return ran.returncode, out, err

    def task(self, commit, skill='check-fixes on this report.'):
        return f'Snapshot {commit}: run /{skill}\n{self.repo}: {commit}\nMore.'

    def log(self):
        with open(f'{self.reviews}/r-1.rw-g.codex.jsonl') as file:
            return [json.loads(line) for line in file]

    def types(self):
        return [one['type'] for one in self.log()]

    def given(self):
        with open(f'{self.bin}/given') as file:
            return [json.loads(line) for line in file]

    def wait_for(self, type):
        for _ in range(200):
            if os.path.exists(f'{self.reviews}/r-1.rw-g.codex.jsonl') and type in self.types():
                return
            time.sleep(0.05)
        self.fail(f'no {type} in the log')

    def test_prints_the_report_and_logs_the_run(self):
        code, out, err = self.run_on(self.task(self.second))
        self.assertEqual((code, err), (0, ''))
        self.assertEqual(out, 'Result for snapshot abc.\n\nNothing is left.\n')
        sent, started, thread, usage, result = self.log()
        self.assertEqual((sent['type'], sent['text']), ('sent', self.task(self.second)))
        self.assertEqual(started['type'], 'started')
        self.assertEqual((thread['type'], thread['id']), ('thread', 'T1'))
        self.assertEqual((usage['type'], usage['input'], usage['output']), ('usage', 40, 7))
        self.assertEqual((result['type'], result['text']), ('result', out[:-1]))
        self.assertLess(abs(result['at'] / 1000 - time.time()), 60)
        with open(f'{self.reviews}/r-1.rw-g.codex-events.jsonl') as file:
            self.assertEqual([json.loads(line) for line in file], GOOD)

    def test_moves_its_worktree_to_the_snapshot_before_a_task(self):
        os.makedirs(f'{self.tree}/folder')
        for one in ('left', 'folder/left'):
            with open(f'{self.tree}/{one}', 'w'):
                pass
        with open(f'{self.tree}/file', 'w') as file:
            file.write('changed')
        self.run_on(self.task(self.second))
        self.assertEqual(self.given()[0]['head'], self.second)
        for one in ('left', 'folder'):
            self.assertFalse(os.path.exists(f'{self.tree}/{one}'))
        self.assertEqual(self.git('status', '--short', where=self.tree), '')

    def test_moves_its_worktree_to_a_snapshot_taken_in_another_worktree(self):
        other = f'{self.repo}/.claude/worktrees/fixes'
        self.git('worktree', 'add', '-q', other)
        # The skill's form, and one in a list
        for i, dash in enumerate(('', '- ')):
            self.git('checkout', '-q', '--detach', self.first, where=self.tree)
            self.run_on(f'Snapshot {self.second}: run /check-fixes on this report.\n'
                        f'{dash}{other}: {self.second}')
            self.assertEqual(self.given()[i]['head'], self.second)

    def test_moves_nothing_for_a_question(self):
        with open(f'{self.tree}/left', 'w'):
            pass
        self.run_on(f'This is a question, not a task.\n{self.repo}: {self.second}')
        self.assertEqual(self.given()[0]['head'], self.first)
        self.assertTrue(os.path.exists(f'{self.tree}/left'))

    def test_refuses_to_move_a_worktree_without_its_name(self):
        with open(f'{self.repo}/left', 'w'):
            pass
        self.set(worktrees={self.repo: self.repo})
        code, _, err = self.run_on(self.task(self.first))
        self.assertEqual(code, 1)
        self.assertIn('is not named r-1-rw-g', err)
        self.assertTrue(os.path.exists(f'{self.repo}/left'))
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.second)
        self.assertEqual(self.types(), ['sent', 'started', 'failed'])

    def test_refuses_a_link_to_another_worktree_of_its_name_too(self):
        other, link = f'{self.dir}/elsewhere/r-1-rw-g', f'{self.dir}/r-1-rw-g'
        self.git('worktree', 'add', '-q', '--detach', other, self.first)
        os.symlink(other, link)
        with open(f'{other}/left', 'w'):
            pass
        # Also from inside the reviewer's own, which `..` seems to lead back to
        os.makedirs(f'{other}/sub')
        os.symlink(f'{other}/sub', f'{self.tree}/child')
        for where in (link, f'{link}/', f'{self.tree}/child/..'):
            self.set(worktrees={self.repo: where})
            code, _, err = self.run_on(self.task(self.second))
            self.assertEqual(code, 1)
            self.assertIn(f'{where} leads to {other}, which may not be', err)
        self.assertTrue(os.path.exists(f'{other}/left'))
        self.assertEqual(self.git('rev-parse', 'HEAD', where=other), self.first)

    def test_moves_a_worktree_in_a_folder_that_a_symlink_leads_to(self):
        os.symlink(os.path.dirname(self.tree), f'{self.dir}/folder')
        self.set(worktrees={self.repo: f'{self.dir}/folder/{os.path.basename(self.tree)}'})
        code, _, err = self.run_on(self.task(self.second))
        self.assertEqual(code, 0, err)
        self.assertEqual(self.git('rev-parse', 'HEAD', where=self.tree), self.second)

    def test_refuses_a_folder_that_is_no_worktree(self):
        # Within the main checkout, and within a worktree, whose git data is its own
        other = f'{self.repo}/.claude/worktrees/user'
        self.git('worktree', 'add', '-q', '--detach', other)
        for checkout in (self.repo, other):
            with self.subTest(checkout=checkout):
                where = f'{checkout}/r-1-rw-g'
                os.makedirs(where)
                with open(f'{checkout}/file', 'w') as file:
                    file.write('not committed')
                self.set(worktrees={self.repo: where})
                code, _, err = self.run_on(self.task(self.first))
                self.assertEqual(code, 1)
                self.assertIn('is no worktree', err)
                self.assertEqual(self.git('rev-parse', 'HEAD', where=checkout), self.second)
                with open(f'{checkout}/file') as file:
                    self.assertEqual(file.read(), 'not committed')

    def test_refuses_a_worktree_of_another_repository(self):
        other = f'{self.dir}/other/r-1-rw-g'
        self.git('clone', '-q', self.repo, other)
        with open(f'{other}/left', 'w'):
            pass
        self.set(worktrees={self.repo: other})
        code, _, err = self.run_on(self.task(self.first))
        self.assertEqual(code, 1)
        self.assertIn('is no worktree of the repository', err)
        self.assertTrue(os.path.exists(f'{other}/left'))
        self.assertEqual(self.git('rev-parse', 'HEAD', where=other), self.second)

    def test_refuses_a_repository_of_its_own_whose_place_is_gone(self):
        # As nothing at the place then tells which repository it was
        other = f'{self.dir}/other/r-1-rw-g'
        self.git('clone', '-q', self.repo, other)
        with open(f'{other}/left', 'w'):
            pass
        self.set(worktrees={f'{self.repo}/gone': other})
        code, _, err = self.run_on(f'Snapshot {self.first}: run /check-fixes on this report.\n'
                                   f'{self.repo}/gone: {self.first}')
        self.assertEqual(code, 1)
        self.assertIn('is no worktree', err)
        self.assertTrue(os.path.exists(f'{other}/left'))
        self.assertEqual(self.git('rev-parse', 'HEAD', where=other), self.second)

    def test_refuses_one_worktree_for_two_snapshots(self):
        # The settings file may name one worktree in two ways
        self.set(worktrees={self.repo: self.tree, f'{self.repo}/gone': f'{self.tree}/'})
        code, _, err = self.run_on(
            f'Snapshots {self.second}, {self.second}: run /check-fixes on this report.\n'
            f'{self.repo}: {self.second}\n{self.repo}/gone: {self.second}')
        self.assertEqual(code, 1)
        self.assertIn('gives one worktree for two of the snapshots', err)
        self.assertEqual(self.git('rev-parse', 'HEAD', where=self.tree), self.first)

    def test_moves_its_worktree_to_a_snapshot_whose_place_is_gone(self):
        self.set(worktrees={f'{self.repo}/gone': self.tree})
        self.run_on(f'Snapshot {self.second}: run /check-fixes on this report.\n'
                    f'{self.repo}/gone: {self.second}')
        self.assertEqual(self.given()[0]['head'], self.second)

    def test_fails_a_task_whose_places_are_not_its_snapshots(self):
        opening = 'run /check-fixes on this report.'
        for text, given in (
                (f'Snapshot {self.second}: {opening}', 'none'),
                (f'Snapshot {self.first}: {opening}\n{self.repo}: {self.second}', self.second),
                (f'Snapshots {self.second}, {self.first}: {opening}\n{self.repo}: {self.second}',
                 self.second)):
            with self.subTest(text=text):
                self.git('checkout', '-q', '--detach', self.first, where=self.tree)
                code, _, err = self.run_on(text)
                self.assertEqual(code, 1)
                self.assertIn(f'give {given}\n', err)
                self.assertEqual(self.git('rev-parse', 'HEAD', where=self.tree), self.first)

    def test_takes_a_short_commit_and_leaves_a_line_of_the_text_alone(self):
        self.run_on(f'{self.task(self.second)}\n{self.repo}: {self.first}'.replace(
            f'Snapshot {self.second}', f'Snapshot {self.second[:8]}'))
        self.assertEqual(self.given()[0]['head'], self.second)
        # The longer of the two that the task gives, as a short one may fit another commit
        for opening, place in ((self.second, self.second[:7]), (self.second[:7], self.second)):
            short = f'Snapshot {opening}: run /check-fixes on this report.\n{self.repo}: {place}'
            self.assertEqual(load().places_of(short), [(self.repo, self.second)])

    def test_takes_a_place_with_a_colon(self):
        other = f'{self.repo}/.claude/worktrees/a:b: c'
        self.git('worktree', 'add', '-q', '--detach', other)
        self.run_on(f'Snapshot {self.second}: run /check-fixes on this report.\n{other}: {self.second}')
        self.assertEqual(self.given()[0]['head'], self.second)

    def test_moves_a_worktree_for_each_snapshot_taken_in_one_checkout(self):
        tree = f'{self.tree}-fixes'
        self.git('worktree', 'add', '-q', '--detach', tree, self.first)
        self.set(worktrees={self.repo: self.tree, f'{self.repo}/gone': tree})
        third = self.commit('three')
        self.run_on(f'Snapshots {self.second}, {third}: run /check-fixes on this report.\n'
                    f'{self.repo}: {self.second}\n{self.repo}: {third}')
        self.assertEqual(self.git('rev-parse', 'HEAD', where=self.tree), self.second)
        self.assertEqual(self.git('rev-parse', 'HEAD', where=tree), third)

    def test_a_git_command_has_a_time_limit(self):
        with open(f'{self.dir}/git', 'w') as file:
            file.write('#!/bin/sh\ntrap \'kill $!; wait; touch "$0.ended"; exit 1\' TERM\n'
                       'sleep 30 > /dev/null 2>&1 &\ntouch "$0.ready"\nwait\n')
        os.chmod(f'{self.dir}/git', 0o755)
        script = load()
        limits = []

        # The limit comes once git runs, however long a busy machine takes to start it
        def communicate(ran, timeout=None):
            limits.append(timeout)
            for _ in range(600):
                if os.path.exists(f'{self.dir}/git.ready') or ran.poll() is not None:
                    break
                time.sleep(0.05)
            raise subprocess.TimeoutExpired('git', timeout)

        with mock.patch.dict(os.environ, PATH=f'{self.dir}:{os.environ["PATH"]}'), \
                mock.patch.object(subprocess.Popen, 'communicate', communicate):
            with self.assertRaisesRegex(script.Failed, f'took over {script.GIT_SECONDS} seconds') as raised:
                script.data_of(self.repo)
        # But as no `Refused`, which main_checkouts_of takes for a path with no checkout
        self.assertNotIsInstance(raised.exception, script.Refused)
        self.assertEqual(limits, [script.GIT_SECONDS])
        # By SIGTERM, on which git removes the lock that would fail the next task
        self.assertTrue(os.path.exists(f'{self.dir}/git.ended'))

    def test_gives_codex_the_rules_above_the_message(self):
        self.run_on(self.task(self.second))
        prompt = self.given()[0]['prompt']
        self.assertTrue(prompt.endswith(f'The message:\n\n{self.task(self.second)}'))
        self.assertIn('Your letter is G: number your findings with it, from G13 on,', prompt)
        self.assertIn(f'- {self.tree} of {self.repo}\n', prompt)
        self.assertIn('/check-fixes/SKILL.md', prompt)

    def test_reads_the_finding_numbers_at_the_start_of_a_line_alone(self):
        self.write('r-1.review', '# Review\n\n### G12. Twelve\r### G99. No heading\n')
        self.run_on(self.task(self.second))
        self.assertIn('from G13 on,', self.given()[0]['prompt'])

    def test_reads_and_prints_utf_8_in_any_locale(self):
        self.write('r-1.review', '# Review\n\n### G12. Caf\u00e9\n')
        # In a checkout whose path is not ASCII either
        other = f'{self.dir}/caf\u00e9'
        self.git('worktree', 'add', '-q', '--detach', other)
        os.mkdir(f'{other}/.claude')
        with open(f'{other}/.claude/settings.json', 'w') as file:
            json.dump({'permissions': {'deny': ['Read(//caf\u00e9)']}}, file, ensure_ascii=False)
        entry = {'name': 'rw-g', 'codex': True, 'model': 'gpt-x', 'effort': 'high',
                 'worktrees': {other: self.tree}}
        self.write('r-1.settings.json', json.dumps({'reviewers': [entry]}, ensure_ascii=False))
        report = 'Result for snapshot abc.\n\nCaf\u00e9, half \ud83d.'
        self.plays([THREAD, said(report), used(100, 60, 7)])
        # Nor does Python's own setting for the streams change them,
        # or an encoding left to the locale stop it
        for more in ({}, {'PYTHONIOENCODING': 'ascii'}, {'PYTHONIOENCODING': 'latin1'}, {'PYTHONIOENCODING': 'utf-8'},
                     {'PYTHONWARNDEFAULTENCODING': '1', 'PYTHONWARNINGS': 'error,ignore::ResourceWarning'}):
            # By the script's own first line, which asks for Python's UTF-8 mode
            with mock.patch.dict(os.environ, {'LC_ALL': 'C', 'PYTHONUTF8': '0', 'PYTHONCOERCECLOCALE': '0',
                                              'PYTHONIOENCODING': '', **more}):
                code, out, err = self.run_on(f'{self.task(self.second)} Caf\u00e9.', by=())
            self.assertEqual((code, out, err), (0, 'Result for snapshot abc.\n\nCaf\u00e9, half ?.\n', ''), more)
            prompt = self.given()[-1]['prompt']
            self.assertIn('from G13 on,', prompt)
            self.assertIn('`Read(//caf\u00e9)`', prompt)
            self.assertTrue(prompt.endswith(' Caf\u00e9.'), prompt[-40:])
            self.assertEqual(self.types()[-2:], ['usage', 'result'], more)

    def test_refuses_a_message_that_is_not_utf_8_before_it_does_anything(self):
        self.run_on(self.task(self.first))
        open(f'{self.tree}/untracked', 'w').close()
        noted = self.log()
        for encoding in ('', 'utf-8', 'latin1', 'utf-16'):
            for message in (self.task(self.second), f'Pause the task at snapshot {self.first}.'):
                with mock.patch.dict(os.environ, PYTHONIOENCODING=encoding):
                    code, out, err = self.run_on(message.encode() + b' \xff', by=())
                self.assertEqual((code, out), (1, ''))
                self.assertRegex(err, r"^the message is not UTF-8: .* can't decode byte 0xff in position \d+: .*\n$")
        self.assertEqual(self.log(), noted)
        self.assertEqual(self.git('rev-parse', 'HEAD', where=self.tree), self.first)
        self.assertTrue(os.path.exists(f'{self.tree}/untracked'))

    def test_says_what_became_of_a_message_in_utf_8_whatever_the_streams_encoding(self):
        self.plays([{'type': 'turn.failed', 'error': {'message': 'Caf\u00e9'}}])
        with mock.patch.dict(os.environ, PYTHONIOENCODING='utf-16'):
            self.assertEqual(self.run_on(f'Pause the task at snapshot {self.second}.'),
                             (0, 'rw-g has no run under way.\n', ''))
            code, out, err = self.run_on(self.task(self.second))
        self.assertEqual((code, out), (1, ''))
        self.assertRegex(err, r'^rw-g failed: .*: Caf\u00e9\n$')

    def test_a_report_that_fails_to_print_is_no_failed_run(self):
        for unbuffered in ('', '1'):
            with mock.patch.dict(os.environ, PYTHONUNBUFFERED=unbuffered):
                ran = self.start(self.task(self.second))
                ran.stdout.close()
                ran.stdout = None
                _, err = ran.communicate(timeout=60)
            self.assertNotEqual(ran.returncode, 0)
            self.assertIn('BrokenPipeError', err)
            self.assertEqual(self.types()[-2:], ['usage', 'result'])

    def test_a_signal_ends_the_print_of_a_report_with_no_word(self):
        # More than a pipe holds, so that the print waits for its reader
        self.plays([THREAD, said('x' * 1_500_000), used(100, 60, 7)])
        ran = self.start(self.task(self.second))
        self.assertTrue(select.select([ran.stdout], [], [], 60)[0])
        ran.send_signal(signal.SIGTERM)
        out, err = ran.communicate(timeout=60)
        self.assertEqual((ran.returncode, err, out[:1]), (-signal.SIGTERM, '', 'x'))
        self.assertEqual(self.types()[-2:], ['usage', 'result'])

    def test_a_signal_while_a_run_notes_its_end_ends_the_script_once_that_is_noted(self):
        # Sent by the script itself, right before it gives a signal its default back,
        # and before it lets the signals through
        sends = '''
import os, runpy, signal, sys
at, sys.argv = sys.argv[1], sys.argv[2:]
def before(call, is_due):
    def sent(*args, **more):
        if is_due(*args):
            os.kill(os.getpid(), signal.SIGTERM)
        return call(*args, **more)
    return sent
if at == 'default':
    signal.signal = before(signal.signal, lambda _, handler: handler is signal.SIG_DFL)
else:
    signal.pthread_sigmask = before(signal.pthread_sigmask, lambda how, _: how == signal.SIG_SETMASK)
runpy.run_path(sys.argv[0], run_name='__main__')
'''
        failed = {'type': 'turn.failed', 'error': {'message': 'No.'}}
        for events, last in [([THREAD, said('Done.'), used(100, 60, 7)], 'result'), ([failed], 'failed')]:
            self.plays(events)
            for at in ('default', 'unblock'):
                ran = self.run_on(self.task(self.second), by=(sys.executable, '-c', sends, at))
                self.assertEqual(ran, (-signal.SIGTERM, '', ''))
                self.assertEqual([one for one in self.types() if one in ('started', 'stopped', last)][-2:],
                                 ['started', last])

    def test_a_signal_blocked_from_the_start_stays_blocked(self):
        blocks = '''
import os, runpy, signal, sys
sys.argv = sys.argv[1:]
signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP])
os.kill(os.getpid(), signal.SIGHUP)
runpy.run_path(sys.argv[0], run_name='__main__')
'''
        self.plays([THREAD, said('Done.'), used(100, 60, 7)])
        ran = self.run_on(self.task(self.second), by=(sys.executable, '-c', blocks))
        self.assertEqual((ran, self.types()[-1]), ((0, 'Done.\n', ''), 'result'))

    def test_runs_with_a_standard_stream_closed(self):
        reviewer = f'{shlex.quote(self.reviews)}/r-1.settings.json rw-g >&-'
        path = f'{self.bin}:{os.environ["PATH"]}'
        for message, args, types in ((self.task(self.second), reviewer, ['usage', 'result']),
                                     (f'Pause the task at snapshot {self.second}.', reviewer, ['result', 'sent']),
                                     ('', '--help <&-', ['result', 'sent'])):
            ran = subprocess.run(
                ['sh', '-c', f'exec {shlex.quote(sys.executable)} {shlex.quote(SCRIPT)} {args}'],
                input=message, capture_output=True, encoding='utf-8', timeout=60, env={**os.environ, 'PATH': path})
            self.assertEqual((ran.returncode, ran.stderr, self.types()[-2:]), (0, '', types))
        ran = subprocess.run(['sh', '-c', f'exec {shlex.quote(sys.executable)} {shlex.quote(SCRIPT)} {reviewer} <&-'],
                             capture_output=True, encoding='utf-8', timeout=60)
        self.assertEqual((ran.returncode, ran.stderr), (1, 'no message on standard input\n'))

    def test_has_codex_ask_its_auto_review_for_more_than_its_sandbox_allows(self):
        with mock.patch.dict(os.environ, SSH_AUTH_SOCK='/agent'):
            self.run_on(self.task(self.second))
        given = self.given()[0]
        args = given['args']
        for one in ('--strict-config', '--ignore-user-config', '--ignore-rules', '--no-subagents',
                    '--approve-for-me', 'allow_login_shell=false'):
            self.assertIn(one, args)
        # A sandbox or an approval policy given besides would take that one's place
        for one in ('--sandbox', '--dangerously-bypass-approvals-and-sandbox', '--add-dir'):
            self.assertNotIn(one, args)
        self.assertFalse([one for one in args if one.startswith(('permissions', 'approval'))])
        self.assertEqual([off for on, off in zip(args, args[1:]) if on == '--disable'],
                         ['apps', 'browser_use', 'computer_use', 'image_generation'])
        for option, value in (('--web-search', 'cached'), ('-m', 'gpt-x'), ('--effort', 'high')):
            self.assertEqual(args[args.index(option) + 1], value)
        self.assertNotIn('SECRET_TOKEN', given['env'])
        self.assertEqual(given['env']['SSH_AUTH_SOCK'], '/agent')
        self.assertTrue(given['has_folder'])
        self.assertFalse(os.path.exists(given['env']['TMPDIR']))

    def test_names_the_deny_rules_of_claude_code(self):
        home = f'{self.dir}/home'
        os.makedirs(f'{home}/.claude')
        # An exception, which holds for its own file's rules alone, is left out
        for path, rules in ((f'{home}/.claude/settings.json', ['Read(//a)', 'Read(/e)', 'Edit(/h)', 'Bash(/f)']),
                            (f'{self.repo}/.claude/settings.json', ['Read(//b)', 'Read(!b)', 'Read(//a)']),
                            (f'{self.repo}/.claude/settings.local.json', ['Bash(c *)', 'Edit(/g)', 'Edit(!g)'])):
            with open(path, 'w') as file:
                json.dump({'permissions': {'deny': rules}}, file)
        # The user's path with a single `/` is in the folder of the user's settings
        named = ('hold for you too: `Read(//a)`, `Read(~/.claude/e)`, `Edit(~/.claude/h)`, `Bash(/f)`, '
                 '`Read(//b)`, `Bash(c *)`, `Edit(/g)`')
        with mock.patch.dict(os.environ, HOME=home):
            self.run_on(self.task(self.second))
        self.assertIn(
            f'{named}.\nIn a Read or Edit rule, a path that opens with `//` is absolute,\n'
            'and one with a single `/` starts at the top folder of each repository and of each worktree of it.\n',
            self.given()[0]['prompt'])
        # Those of the checkout that a task's snapshot was taken in too
        other = f'{self.repo}/.claude/worktrees/fixes'
        self.git('worktree', 'add', '-q', '--detach', other)
        os.makedirs(f'{other}/.claude')
        with open(f'{other}/.claude/settings.local.json', 'w') as file:
            json.dump({'permissions': {'deny': ['Read(//d)']}}, file)
        # But not of a path that the task's text names in a line of the same form
        os.makedirs(f'{self.dir}/named/.claude')
        with open(f'{self.dir}/named/.claude/settings.json', 'w') as file:
            json.dump({'permissions': {'deny': ['Read(//i)']}}, file)
        text = f'\n\nThe release before it:\n{self.dir}/named: {self.first}'
        with mock.patch.dict(os.environ, HOME=home):
            self.run_on(self.task(self.second).replace(f'{self.repo}: ', f'{other}: ') + text)
        self.assertIn(f'{named}, `Read(//d)`.\n', self.given()[1]['prompt'])
        # And above a later message, which goes on with that task
        with mock.patch.dict(os.environ, HOME=home):
            self.run_on('This is a question, not a task.')
        self.assertIn(f'{named}, `Read(//d)`.\n', self.given()[2]['prompt'])
        # Those of the main checkout for a place that is gone
        self.set(worktrees={f'{self.repo}/gone': self.tree})
        with mock.patch.dict(os.environ, HOME=home):
            self.run_on(self.task(self.second).replace(f'{self.repo}: ', f'{self.repo}/gone: '))
        self.assertIn(f'{named}.\n', self.given()[3]['prompt'])
        # Those of the settings file's checkout, a worktree itself, above a question
        self.set(worktrees={other: self.tree})
        with mock.patch.dict(os.environ, HOME=home):
            self.run_on('This is a question, not a task.')
        self.assertIn('`Read(//d)`', self.given()[4]['prompt'])

    def test_names_the_deny_rules_of_every_repository(self):
        other = f'{self.dir}/other'
        tree, fixes = f'{other}/r-1-rw-g', f'{other}/fixes'
        self.git('clone', '-q', self.repo, other)
        for path in (tree, fixes):
            self.git('worktree', 'add', '-q', '--detach', path, self.first, where=other)
        # The main checkout, which neither the settings file nor the task names, and the task's
        for path, rule in ((other, 'Read(//a)'), (fixes, 'Read(//b)')):
            os.makedirs(f'{path}/.claude')
            with open(f'{path}/.claude/settings.local.json', 'w') as file:
                json.dump({'permissions': {'deny': [rule]}}, file)
        self.set(worktrees={self.repo: self.tree, f'{self.dir}/gone': tree})
        with mock.patch.dict(os.environ, HOME=self.dir):
            self.run_on(f'Snapshots {self.second}, {self.second}: run /check-fixes on this report.\n'
                        f'{self.repo}: {self.second}\n{fixes}: {self.second}')
        self.assertIn('hold for you too: `Read(//a)`, `Read(//b)`.\n', self.given()[0]['prompt'])

    def test_reads_the_settings_of_a_checkout_once(self):
        os.makedirs(f'{self.repo}/.claude', exist_ok=True)
        with open(f'{self.repo}/.claude/settings.json', 'w') as file:
            json.dump({'permissions': {'deny': ['Read(//a)']}}, file)
        alias = f'{self.dir}/alias'
        os.symlink(self.repo, alias)
        script = load()
        with mock.patch.dict(os.environ, HOME=self.dir), \
                mock.patch.object(script, 'open', create=True, side_effect=open) as opened:
            self.assertEqual(script.denied_in([self.repo, alias, f'{alias}/']), ['Read(//a)'])
        self.assertEqual(opened.call_count, 1)

    def test_finds_the_main_checkout_of_each_kind_of_repository(self):
        script = load()
        self.assertEqual(script.main_checkouts_of(self.tree), [self.repo])
        # One whose name ends in a blank, one of a submodule, and none of a bare repository
        # or of one that keeps its git data elsewhere, with no `core.worktree`
        around, bare = f'{self.dir}/around', f'{self.dir}/bare/r.git'
        for i, blank in enumerate(' \r\n'):
            main, tree = f'{self.dir}/main{blank}', f'{self.dir}/tree-{i}'
            self.git('clone', '-q', self.repo, main)
            self.git('worktree', 'add', '-q', '--detach', tree, where=main)
            self.assertEqual(script.main_checkouts_of(tree), [main])
        self.git('init', '-q', around)
        self.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', self.repo, 'sub', where=around)
        self.git('worktree', 'add', '-q', '--detach', f'{self.dir}/of-sub', where=f'{around}/sub')
        self.assertEqual(script.main_checkouts_of(f'{self.dir}/of-sub'), [f'{around}/sub'])
        self.git('clone', '-q', '--bare', self.repo, bare)
        self.git('worktree', 'add', '-q', '--detach', f'{self.dir}/of-bare', where=bare)
        self.assertEqual(script.main_checkouts_of(f'{self.dir}/of-bare'), [])
        os.mkdir(f'{self.dir}/kept')
        self.git('clone', '-q', '--separate-git-dir', f'{self.dir}/kept/data.git', self.repo, f'{self.dir}/apart')
        self.git('worktree', 'add', '-q', '--detach', f'{self.dir}/of-apart', where=f'{self.dir}/apart')
        self.assertEqual(script.main_checkouts_of(f'{self.dir}/of-apart'), [])
        # Nor is it the unrelated checkout that holds that data, be its own data there or gone,
        # but the one that `core.worktree` gives
        self.git('init', '-q', f'{self.dir}/kept')
        self.assertEqual(script.main_checkouts_of(f'{self.dir}/of-apart'), [])
        os.rename(f'{self.dir}/kept/.git', f'{self.dir}/moved.git')
        with open(f'{self.dir}/kept/.git', 'w') as file:
            file.write('gitdir: gone\n')
        self.assertEqual(script.main_checkouts_of(f'{self.dir}/of-apart'), [])
        self.git('config', 'core.worktree', f'{self.dir}/apart', where=f'{self.dir}/apart')
        self.assertEqual(script.main_checkouts_of(f'{self.dir}/of-apart'), [f'{self.dir}/apart'])
        # It may hold no `.git`, as one that yadm sets up, and be the folder that holds that data
        os.remove(f'{self.dir}/apart/.git')
        self.assertEqual(script.main_checkouts_of(f'{self.dir}/of-apart'), [f'{self.dir}/apart'])
        self.git(f'--git-dir={self.dir}/kept/data.git', 'config', 'core.worktree', f'{self.dir}/kept')
        self.assertEqual(script.main_checkouts_of(f'{self.dir}/of-apart'), [f'{self.dir}/kept'])
        # Or, with no `core.worktree`, the folder that holds that data, once its `.git` leads there
        self.git(f'--git-dir={self.dir}/kept/data.git', 'config', '--unset', 'core.worktree')
        with open(f'{self.dir}/kept/.git', 'w') as file:
            file.write('gitdir: data.git\n')
        self.assertEqual(script.main_checkouts_of(f'{self.dir}/of-apart'), [f'{self.dir}/kept'])
        os.remove(f'{self.dir}/kept/.git')
        os.symlink('data.git', f'{self.dir}/kept/.git')
        self.assertEqual(script.main_checkouts_of(f'{self.dir}/of-apart'), [f'{self.dir}/kept'])
        # And a lookup that a signal ends fails the run, rather than leave its rules out
        for warning, said in (('echo x; ', 'no error output'), ('echo "warning: x" >&2; ', 'warning: x')):
            with open(f'{self.bin}/git', 'w') as file:
                file.write(f'#!/bin/sh\ncase "$*" in *--resolve-git-dir*) {warning}kill -9 $$ ;; esac\n'
                           f'exec {shlex.quote(shutil.which("git"))} "$@"\n')
            os.chmod(f'{self.bin}/git', 0o755)
            with mock.patch.dict(os.environ, PATH=f'{self.bin}:{os.environ["PATH"]}'), \
                    self.assertRaisesRegex(script.Failed, f' ended with status -9: {said}$'):
                script.main_checkouts_of(f'{self.dir}/of-apart')
            os.remove(f'{self.bin}/git')
        # As git's own refusal does, with its words,
        # also where the temporary folder is in a repository
        with mock.patch.dict(os.environ, GIT_CEILING_DIRECTORIES=self.dir), \
                self.assertRaisesRegex(script.Refused, ' ended with status 128: fatal: not a git repository'):
            script.git(self.bin, 'rev-parse', '--git-dir')
        # But a bare repository has none, also under that name
        self.git('clone', '-q', '--bare', self.repo, f'{self.dir}/beside/.git')
        self.git('worktree', 'add', '-q', '--detach', f'{self.dir}/of-beside', where=f'{self.dir}/beside/.git')
        self.assertEqual(script.main_checkouts_of(f'{self.dir}/of-beside'), [])
        # A checkout that git cannot name fails the run, rather than leave its rules out
        os.rename(f'{around}/sub', f'{around}/moved')
        with self.assertRaises(script.Failed):
            script.main_checkouts_of(f'{self.dir}/of-sub')

    def test_names_a_settings_file_of_claude_code_that_does_not_parse(self):
        path = f'{self.repo}/.claude/settings.json'
        with open(path, 'w') as file:
            file.write('{"permissions": {"deny": ["Read(//a)",]}}')
        code, _, err = self.run_on(self.task(self.second))
        self.assertEqual(code, 1)
        self.assertIn(f'rw-g failed: {path} does not parse: ', err)

    def test_logs_that_a_run_failed_whatever_failed_it(self):
        with open(f'{self.repo}/.claude/settings.json', 'w') as file:
            json.dump({'permissions': {'deny': None}}, file)
        code, _, err = self.run_on(self.task(self.second))
        self.assertEqual(code, 1)
        self.assertIn('rw-g failed: TypeError: ', err)
        self.assertEqual(self.types(), ['sent', 'started', 'failed'])

    def test_names_no_deny_rules_when_there_are_none(self):
        with mock.patch.dict(os.environ, HOME=self.dir):
            self.run_on(self.task(self.second))
        prompt = self.given()[0]['prompt']
        self.assertNotIn('deny rules', prompt)
        self.assertIn('password.\nNever look', prompt)

    def test_keeps_the_report_when_the_temporary_folder_cannot_be_deleted(self):
        # As while a command that Codex left running writes there
        with open(f'{self.dir}/sitecustomize.py', 'w') as file:
            file.write('import tempfile\ndef cleanup(self):\n    raise OSError("not empty")\n'
                       'tempfile.TemporaryDirectory.cleanup = cleanup\n')
        with mock.patch.dict(os.environ, PYTHONPATH=self.dir):
            code, out, err = self.run_on(self.task(self.second))
        self.assertEqual((code, err), (0, ''))
        self.assertIn('Nothing is left.', out)
        self.assertEqual(self.types()[-1], 'result')

    def test_lets_codex_write_the_worktrees_of_every_repository(self):
        other, tree = f'{self.dir}/other', f'{self.dir}/other/r-1-rw-g'
        self.git('clone', '-q', self.repo, other)
        self.git('worktree', 'add', '-q', '--detach', tree, self.first, where=other)
        self.set(worktrees={self.repo: self.tree, other: tree})
        self.run_on(f'Snapshots {self.second}, {self.second}: run /check-fixes on this report.\n'
                    f'{self.repo}: {self.second}\n{other}: {self.second}')
        args = self.given()[0]['args']
        self.assertEqual(args[args.index('-C') + 1], self.tree)
        self.assertEqual(args[args.index('--add-dir') + 1], tree)
        self.assertEqual(self.git('rev-parse', 'HEAD', where=tree), self.second)

    def test_goes_on_with_its_thread(self):
        self.run_on(self.task(self.second))
        self.set(model='gpt-y', effort='low')
        self.run_on('This is a question, not a task.')
        args = self.given()[1]['args']
        self.assertEqual(args[-3:], ['resume', 'T1', '-'])
        # With the model and the effort that the settings file gives now
        self.assertEqual([args[args.index(one) + 1] for one in ('-m', '--effort')], ['gpt-y', 'low'])
        # Codex refuses it with a resume
        self.assertNotIn('--no-subagents', args)
        self.assertEqual(self.types().count('thread'), 1)

    def test_a_pause_stops_the_run_under_way(self):
        self.plays([THREAD, 60])
        ran = self.start(self.task(self.second))
        self.wait_for('thread')
        code, out, _ = self.run_on(f'Pause the task at snapshot {self.second}.\nStop.')
        self.assertEqual((code, out), (0, 'rw-g has no run under way.\n'))
        out, _ = ran.communicate(timeout=20)
        self.assertEqual(ran.returncode, 0)
        self.assertIn('was stopped', out)
        self.assertEqual(self.types(), ['sent', 'started', 'thread', 'sent', 'stopped'])
        self.plays(GOOD)
        self.run_on(self.task(self.second))
        self.assertEqual(self.given()[1]['args'][-3:], ['resume', 'T1', '-'])
        self.assertEqual(self.types()[-1], 'result')

    def test_a_pause_counts_from_when_the_run_takes_the_lock(self):
        script = load()
        run, pause = (script.Log(f'{self.reviews}/log') for _ in range(2))
        for one in (run, pause):
            self.addCleanup(one.file.close)
        text = f'Pause the task at snapshot {self.second}.'
        pause.add('sent', text=text)
        self.assertTrue(run.lock())
        run.add('sent', text=self.task(self.second))
        self.assertFalse(run.is_paused())
        pause.add('sent', text=text)
        run.add('started')
        self.assertTrue(run.is_paused())

    def test_a_pause_noted_right_as_the_run_takes_the_lock_counts(self):
        script = load()
        run, pause = (script.Log(f'{self.reviews}/log') for _ in range(2))
        for one in (run, pause):
            self.addCleanup(one.file.close)
        take = script.fcntl.flock

        def flock(*args):
            take(*args)
            pause.add('sent', text=f'Pause the task at snapshot {self.second}.')
        with mock.patch.object(script.fcntl, 'flock', flock):
            self.assertTrue(run.lock())
        self.assertTrue(run.is_paused())

    def test_a_pause_while_its_worktree_moves_starts_no_codex(self):
        log = f'{self.reviews}/r-1.rw-g.codex.jsonl'
        pause = json.dumps({'at': 1, 'type': 'sent', 'text': f'Pause the task at snapshot {self.second}.'})
        with open(f'{self.bin}/git', 'w') as file:
            file.write(f'#!/bin/sh\ncase "$*" in *checkout*) echo \'{pause}\' >> \'{log}\';; esac\n'
                       f'PATH=${{PATH#*:}} exec git "$@"\n')
        os.chmod(f'{self.bin}/git', 0o755)
        code, out, _ = self.run_on(self.task(self.second))
        self.assertEqual(code, 0)
        self.assertIn('was stopped', out)
        self.assertEqual(self.types(), ['sent', 'started', 'sent', 'stopped'])
        self.assertFalse(os.path.exists(f'{self.bin}/given'))

    def test_goes_on_after_a_line_that_a_killed_run_left_unfinished(self):
        self.run_on(self.task(self.second))
        with open(f'{self.reviews}/r-1.rw-g.codex.jsonl', 'a') as file:
            file.write('{"at": 1, "type": "started"}\n{"at": 2, "type": "res')
        for _ in range(2):
            code, out, err = self.run_on('This is a question, not a task.')
            self.assertEqual((code, err), (0, ''))
        with open(f'{self.reviews}/r-1.rw-g.codex.jsonl') as file:
            lines = file.read().split('\n')
        cut = lines.index('{"at": 2, "type": "res')
        self.assertEqual([json.loads(line)['type'] for line in lines[cut + 1:cut + 4]],
                         ['failed', 'sent', 'started'])

    def test_a_pause_with_no_run_is_logged_alone(self):
        self.run_on(self.task(self.second))
        self.run_on(f'Drop the task at snapshot {self.second}.')
        self.assertEqual(self.types()[-2:], ['result', 'sent'])
        self.assertEqual(len(self.given()), 1)

    def test_a_signal_stops_codex(self):
        self.plays([THREAD, 60])
        ran = self.start(self.task(self.second))
        self.wait_for('thread')
        ran.send_signal(signal.SIGTERM)
        ran.communicate(timeout=20)
        self.assertEqual(self.types()[-1], 'stopped')
        # In the C locale, as in another macOS's pgrep fails at any process's non-UTF-8 argument
        left = subprocess.run(['pgrep', '-f', self.bin], capture_output=True, text=True,
                              env={**os.environ, 'LC_ALL': 'C'})
        # 1 when nothing matches, and more when it fails
        self.assertEqual((left.returncode, left.stdout, left.stderr), (1, '', ''))

    def test_refuses_a_message_during_a_run(self):
        self.plays([THREAD, 60])
        ran = self.start(self.task(self.second))
        self.wait_for('thread')
        code, _, err = self.run_on('This is a question, not a task.')
        self.assertEqual(code, 1)
        self.assertIn('still works on a message', err)
        self.assertEqual(self.types(), ['sent', 'started', 'thread'])
        ran.terminate()
        ran.communicate(timeout=20)

    def test_notes_that_the_run_before_was_killed(self):
        self.plays([THREAD, 3])
        ran = self.start(self.task(self.second))
        self.wait_for('thread')
        ran.kill()
        ran.communicate(timeout=20)
        self.plays(GOOD)
        self.run_on('Go on.\nYour run was killed.')
        self.assertEqual(self.types()[2:6], ['thread', 'failed', 'sent', 'started'])
        self.assertEqual(self.types()[-1], 'result')

    def test_fails_with_the_reason_codex_gives(self):
        self.plays([THREAD, {'type': 'error', 'message': 'no such model'},
                    {'type': 'turn.failed', 'error': {'message': 'no such model at all'}}, {'exit': 1}])
        code, out, err = self.run_on(self.task(self.second))
        self.assertEqual((code, out), (1, ''))
        self.assertIn('no such model at all', err)
        self.assertEqual(self.types()[-1], 'failed')
        self.assertIn('no such model at all', self.log()[-1]['text'])

    def test_fails_with_what_codex_says_on_stderr(self):
        self.plays([{'exit': 2}])
        code, _, err = self.run_on(self.task(self.second))
        self.assertEqual(code, 1)
        self.assertIn('status 2: a word on stderr', err)

    def test_fails_when_codex_ends_before_its_turn_does(self):
        self.plays([THREAD, said('On it.')])
        self.assertEqual(self.run_on(self.task(self.second))[0], 1)
        self.assertEqual(self.types()[-1], 'failed')

    def test_fails_at_its_time_limit(self):
        self.plays([THREAD, 60])
        code, _, err = self.run_on(self.task(self.second), '--minutes', '0.02')
        self.assertEqual(code, 1)
        self.assertIn('its limit', err)
        self.assertEqual(self.types()[-1], 'failed')

    def test_fails_at_its_time_limit_once_codex_has_closed_its_output(self):
        self.plays([THREAD, {'close': 60}])
        code, _, err = self.run_on(self.task(self.second), '--minutes', '0.02')
        self.assertEqual(code, 1)
        self.assertIn('its limit', err)

    def test_refuses_a_reviewer_that_is_no_codex_one(self):
        code, _, err = self.run_on('Go on.', name='rw-a')
        self.assertEqual(code, 1)
        self.assertIn('has no Codex reviewer rw-a', err)

    def test_reads_a_report_longer_than_a_pipe_holds(self):
        long = 'Result for snapshot abc.\n' + 'é' * 300000
        self.plays([THREAD, said(long), used(1, 0, 1)])
        self.assertEqual(self.run_on(self.task(self.second))[1], f'{long}\n')

    def test_fails_a_task_at_a_commit_that_the_repository_lacks(self):
        code, out, _ = self.run_on(self.task('f' * 40))
        self.assertEqual((code, out, self.types()[-1]), (1, '', 'failed'))
        self.assertFalse(os.path.exists(f'{self.bin}/given'))

    def test_kills_a_codex_that_ignores_the_signal(self):
        self.plays([{'deaf': 100}])
        ran = self.start(self.task(self.second))
        self.wait_for('thread')
        code, _, _ = self.run_on(f'Pause the task at snapshot {self.second}.')
        self.assertEqual((code, self.types()[-1]), (0, 'stopped'))
        ran.communicate(timeout=20)
        with self.assertRaises(ProcessLookupError):
            os.kill(self.given()[0]['pid'], 0)

    def test_fails_when_codex_fails_after_its_turn_or_says_nothing(self):
        for events in ([*GOOD, {'exit': 3}], [THREAD, used(1, 0, 1)]):
            with self.subTest(events=events):
                self.plays(events)
                code, out, _ = self.run_on(self.task(self.second))
                self.assertEqual((code, out, self.types()[-1]), (1, '', 'failed'))

    def test_refuses_an_empty_message(self):
        self.assertEqual(self.run_on(' \n')[0], 1)
        self.assertFalse(os.path.exists(f'{self.bin}/given'))

    def test_logs_a_failure_that_names_a_path_of_any_bytes(self):
        log = load().Log(f'{self.reviews}/log')
        self.addCleanup(log.file.close)
        text = f'git -C {os.fsdecode(bytes([0x2f, 0xfa]))} failed'
        log.add('failed', text=text)
        self.assertEqual([line['text'] for line in log.lines()], [text])

    def test_a_pause_notes_the_end_of_a_killed_run(self):
        self.plays([THREAD, 3])
        ran = self.start(self.task(self.second))
        self.wait_for('thread')
        ran.kill()
        ran.communicate(timeout=20)
        self.run_on(f'Pause the task at snapshot {self.second}.')
        self.assertEqual(self.types()[-2:], ['sent', 'stopped'])

    def test_a_hangup_stops_the_run(self):
        self.plays([THREAD, 60])
        ran = self.start(self.task(self.second))
        self.wait_for('thread')
        ran.send_signal(signal.SIGHUP)
        ran.communicate(timeout=20)
        self.assertEqual(self.types()[-1], 'stopped')

    def test_moves_the_worktree_of_the_repository_that_another_checkout_is_of(self):
        other, tree = f'{self.dir}/other', f'{self.dir}/other/r-1-rw-g'
        fixes = f'{self.dir}/other-fixes'
        self.git('clone', '-q', self.repo, other)
        for one in (tree, fixes):
            self.git('worktree', 'add', '-q', '--detach', one, self.first, where=other)
        self.set(worktrees={self.repo: self.tree, other: tree})
        self.run_on(f'Snapshot {self.second}: run /check-fixes on this report.\n{fixes}: {self.second}')
        self.assertEqual(self.git('rev-parse', 'HEAD', where=tree), self.second)
        self.assertEqual(self.git('rev-parse', 'HEAD', where=self.tree), self.first)


if __name__ == '__main__':
    unittest.main()
