"""Tests of the live-context script, run on small transcripts:
python3 -B -m unittest test_live_context"""
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'live-context')


def user(uuid, parent, content):
    return {'type': 'user', 'uuid': uuid, 'parentUuid': parent, 'message': {'role': 'user', 'content': content}}


def assistant(uuid, parent, content, message_id=None):
    message = {'role': 'assistant', 'content': content, **({'id': message_id} if message_id else {})}
    return {'type': 'assistant', 'uuid': uuid, 'parentUuid': parent, 'message': message}


def call(uuid, parent, tool_id, command):
    return assistant(uuid, parent, [{'type': 'tool_use', 'id': tool_id, 'name': 'Bash', 'input': {'command': command}}])


def result(uuid, parent, tool_id, text):
    return user(uuid, parent, [{'type': 'tool_result', 'tool_use_id': tool_id, 'content': text}])


def unmarked(text, count=0):
    """Return a rendering's text without its `[thinking] ` lines,
    or without the first `count` of them, as reads that start inside a passage show it,
    so that a read of it shows no thinking only when the script knows the call for one."""
    return re.sub(r'(?m)^\[thinking\] .*\n', '', text, count=count)


class LiveContext(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)

    def path(self, name):
        return os.path.join(self.folder.name, name)

    def render(self, records, raw=b'', name='t.jsonl', env=None):
        """Return the rendering of a transcript of records, with raw bytes after them."""
        return self.run_on(records, raw, name, env).stdout

    def run_on(self, records, raw=b'', name='t.jsonl', env=None, timeout=None):
        """Return the run of the script on a transcript of records, with raw bytes after them,
        with the environment variables given added, failing when it runs past the timeout given."""
        os.makedirs(os.path.dirname(self.path(name)), exist_ok=True)
        with open(self.path(name), 'wb') as file:
            file.write(b''.join(json.dumps(one).encode() + b'\n' for one in records) + raw)
        ran = subprocess.run([sys.executable, SCRIPT, self.path(name)], capture_output=True, text=True,
                             env={**os.environ, **(env or {})}, timeout=timeout)
        self.assertEqual(ran.returncode, 0, ran.stderr)
        return ran

    def rendering(self, text):
        """Write an earlier rendering and return the line that hands it over."""
        with open(self.path('r.md'), 'w') as file:
            file.write(text)
        return f"The file {self.path('r.md')} is your previous live context."

    def chain(self, handover, steps):
        """Return a transcript's records that hand over a rendering,
        then run each command given, with the output given,
        a command given as a dictionary being the input of a Read."""
        records = [user('u0', None, handover)]
        for i, (command, output) in enumerate(steps):
            parent = records[-1]['uuid']
            records += [assistant(f'c{i}', parent, [{'type': 'tool_use', 'id': f't{i}', 'name': 'Read', 'input': command}])
                        if isinstance(command, dict) else call(f'c{i}', parent, f't{i}', command),
                        result(f'r{i}', f'c{i}', f't{i}', output)]
        return records

    def test_a_rewound_branch_is_left_out(self):
        out = self.render([
            user('u1', None, 'Task 1'),
            assistant('a1', 'u1', 'Result 1'),
            user('u2', 'a1', 'A task sent by mistake'),
            assistant('a2', 'u2', 'Working on the mistaken task'),
            user('u3', 'a1', 'The real task 2'),
        ])
        self.assertIn('Result 1', out)
        self.assertIn('The real task 2', out)
        self.assertNotIn('mistake', out)

    def test_parallel_calls_and_their_results_are_kept(self):
        out = self.render([
            user('u1', None, 'Task'),
            assistant('a1', 'u1', [{'type': 'tool_use', 'id': 't1', 'name': 'Bash', 'input': {'command': 'one'}}], 'm1'),
            assistant('a2', 'a1', [{'type': 'tool_use', 'id': 't2', 'name': 'Bash', 'input': {'command': 'two'}}], 'm1'),
            result('r1', 'a1', 't1', 'out one'),
            result('r2', 'a2', 't2', 'out two'),
            assistant('a3', 'r2', 'Done'),
        ])
        for text in ('"one"', '"two"', 'out one', 'out two', 'Done'):
            self.assertIn(text, out)

    def test_a_preserved_segment_is_spliced_after_the_summary(self):
        boundary = {'type': 'system', 'subtype': 'compact_boundary', 'uuid': 'b', 'parentUuid': None,
                    'compactMetadata': {'preservedSegment': {'headUuid': 'k1', 'anchorUuid': 's', 'tailUuid': 'k2'}}}
        out = self.render([
            user('k1', None, 'Kept task'),
            assistant('k2', 'k1', 'Kept result'),
            boundary,
            user('s', 'b', 'The summary'),
            user('u4', 's', 'Task 4'),
        ])
        self.assertLess(out.index('The summary'), out.index('Kept task'))
        self.assertLess(out.index('Kept result'), out.index('Task 4'))

    def test_a_preserved_segment_that_is_missing_is_warned_of(self):
        for head, tail in (('k0', 'k2'), ('k1', 'k9')):
            boundary = {'type': 'system', 'subtype': 'compact_boundary', 'uuid': 'b', 'parentUuid': None,
                        'compactMetadata': {'preservedSegment': {'headUuid': head, 'anchorUuid': 's',
                                                                 'tailUuid': tail}}}
            ran = self.run_on([
                user('k1', None, 'Kept task'),
                assistant('k2', 'k1', 'Kept result'),
                boundary,
                user('s', 'b', 'The summary'),
            ])
            self.assertIn('messages the last compaction kept are missing', ran.stderr)

    def test_quoted_thinking_is_left_out_and_other_results_lose_only_their_passages_of_it(self):
        handover_text = ('## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-TSV\tsecond column\t\n'
                         '## user and more SECRET-B\n\n## assistant\nThe answer\n')
        handover = self.rendering(handover_text)
        # Another file's lines lose a passage from a `[thinking] ` line to the next record
        # or their end, as they may be a read of a rendering that the script does not know for one,
        # but keep the lines before it and after it, and a line of thinking outside a passage
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', f"cat {self.path('r.md')}"),
            result('r1', 'c1', 't1', handover_text),
            call('c2', 'r1', 't2', 'tail -n 4 notes'),
            result('r2', 'c2', 't2', '1\tRule A\n2\t[thinking] is how a thought was marked\n3\tRule B\n\n'
                                     '## assistant\nline three'),
            call('c3', 'r2', 't3', 'cat run.sh'),
            result('r3', 'c3', 't3', 'if x; then\nSECRET-TSV\tsecond column\t\nfi\n[thinking] is the mark\nRule C'),
        ])
        self.assertNotIn('SECRET-A', out)
        self.assertNotIn('SECRET-B', out)
        self.assertIn('The answer', out)
        for line in ('[thinking] is how a thought was marked', 'Rule B', '[thinking] is the mark', 'Rule C'):
            self.assertNotIn(line, out)
        for line in ('1\tRule A', '## assistant\nline three', 'SECRET-TSV\tsecond column\t\nfi'):
            self.assertIn(line, out)

    def test_a_read_of_a_rendering_that_is_not_known_for_one_loses_the_passages_that_it_shows(self):
        handover = self.rendering('## user\nFix C319 now.\n\n## assistant\nDone with C319.\n')
        other = ('## user\nReview it.\n\n## assistant\n[thinking] OTHER-A I should look.\n'
                 'OTHER-B C319 needs care.\n\n## assistant\nFine.\n')
        with open(self.path('rw-b.md'), 'w') as file:
            file.write(other)
        # In code that another shell runs, which the script does not find,
        # and through a script that names no rendering
        above = os.path.dirname(self.folder.name)
        for command in (f"cat << \\\n'EOF' | bash\ngrep -rh -A 5 Review {above}\nEOF", './show-reviews'):
            out = self.render(self.chain(handover, [(command, other)]))
            self.assertNotIn('OTHER', out)
            self.assertIn('## user\nReview it.', out)
            self.assertIn('## assistant\nFine.', out)

    def test_a_read_of_a_gone_rendering_shows_no_thinking(self):
        text = ('## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\nSECRET-TSV\tcolumn\t\n'
                'SECRET-C\n\n## assistant\nThe answer\n')
        handover = self.rendering(text)
        lines = text.split('\n')
        records = [user('u1', None, handover)]
        for i, (command, output) in enumerate((
                (f"tail -n +6 {self.path('r.md')} | head -n 5", '\n'.join(lines[5:10])),
                (f"head -n 7 {self.path('r.md')} | tail -n 3", '\n'.join(lines[4:7])),
                (f"cat {self.path('r.md')}", text))):
            records += [call(f'c{i}', records[-1]['uuid'], f't{i}', command), result(f'r{i}', f'c{i}', f't{i}', output)]
        os.remove(self.path('r.md'))
        out = self.render(records)
        self.assertNotIn('SECRET', out)
        self.assertIn('The answer', out)

    def test_a_saved_output_of_a_read_shows_no_thinking(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nThe answer\n'
        handover = self.rendering(text)
        saved = self.path('tool-results/x1.txt')

        def wrapper(path, preview):
            return (f'<persisted-output>\nOutput too large (90KB). Full output saved to: {path}\n\n'
                    f'Preview (first 2KB):\n{preview}\n...\n</persisted-output>')
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', f"sed -n '1,400p' {self.path('r.md')}"),
            result('r1', 'c1', 't1', wrapper(saved, '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts')),
            call('c2', 'r1', 't2', f'tail -n +6 {saved}'),
            result('r2', 'c2', 't2', 'SECRET-B\n\n## assistant\nThe answer\n...'),
            call('c3', 'r2', 't3', 'cat big.log'),
            result('r3', 'c3', 't3', wrapper(self.path('tool-results/x2.txt'), 'log line')),
        ])
        self.assertNotIn('SECRET', out)
        # A wrapper's lines are no lines of the rendering, so its `...` is no thought
        self.assertIn('The answer\n...', out)
        self.assertIn('log line\n...\n</persisted-output>', out)

    def test_a_slice_of_a_saved_output_of_a_rendering_changed_since_the_read_that_saved_it_shows_none_of_it(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'SECRET-B the fix needs C319.\nSECRET-C and C319 needs a test.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        lines = text.split('\n')
        saved = self.path('tool-results/x1.txt')
        wrapper = f'<persisted-output>\nOutput too large (90KB). Full output saved to: {saved}\n</persisted-output>'
        numbered = ''.join(f'{n:6}\t{lines[n - 1]}\n' for n in range(6, 11))
        # The output holds the rendering as the `cat` showed it in 2020,
        # and the Read of it from line 6 comes in 2022,
        # after the file came to hold another rendering in 2021
        records = self.chain(handover, [(f"cat {self.path('r.md')}", wrapper),
                                        ({'file_path': saved, 'offset': 6}, numbered)])
        for one, year in zip(records, (2020, 2020, 2020, 2022, 2022)):
            one['timestamp'] = f'{year}-01-01T00:00:00.000Z'
        self.rendering('## user\nAnother task\n\n## assistant\nDone.\n')
        os.utime(self.path('r.md'), (1609459200, 1609459200))
        out = self.render(records)
        self.assertNotIn('SECRET', out)
        self.assertIn('    10\tDone with C319.', out)

    def test_a_slice_of_an_output_saved_from_a_saved_output_is_timed_by_the_read_of_the_rendering(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'SECRET-B the fix needs C319.\nSECRET-C and C319 needs a test.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        lines = text.split('\n')
        first, second = self.path('tool-results/x1.txt'), self.path('tool-results/x2.txt')

        def wrapper(path):
            return f'<persisted-output>\nOutput too large (90KB). Full output saved to: {path}\n</persisted-output>'
        numbered = ''.join(f'{n:6}\t{lines[n - 1]}\n' for n in range(6, 11))
        # The first output holds the rendering as the `cat` showed it in January 2020,
        # the file holds another rendering from July 2020,
        # a `cat` of the first output saves the second in 2021, and the Read of it comes in 2022
        records = self.chain(handover, [(f"cat {self.path('r.md')}", wrapper(first)),
                                        (f'cat {first}', wrapper(second)),
                                        ({'file_path': second, 'offset': 6}, numbered)])
        for one, year in zip(records, (2020, 2020, 2020, 2021, 2021, 2022, 2022)):
            one['timestamp'] = f'{year}-01-01T00:00:00.000Z'
        self.rendering('## user\nAnother task\n\n## assistant\nDone.\n')
        os.utime(self.path('r.md'), (1593561600, 1593561600))
        out = self.render(records)
        self.assertNotIn('SECRET', out)
        self.assertIn('    10\tDone with C319.', out)

    def test_a_listing_loses_a_passage_whose_thinking_line_it_puts_after_a_path(self):
        out = self.render([
            user('u1', None, 'Task'),
            call('c1', 'u1', 't1', 'grep -rn C319 notes'),
            result('r1', 'c1', 't1', 'notes/a.md:2:C319 is open.\n'
                   'notes/copy.md:5:[thinking] SECRET-A I should look at C319.\n'
                   'notes/copy.md:6:SECRET-B the fix needs C319.'),
            call('c2', 'r1', 't2', 'grep -r C319 notes'),
            result('r2', 'c2', 't2', 'notes/copy.md:[thinking] SECRET-C and C319 needs a test.\n'
                   'notes/copy.md:SECRET-D C319 again.'),
            # A `grep -B` puts a `-` after the path of a line before a match
            call('c3', 'r2', 't3', 'grep -rn -B 1 C319 notes'),
            result('r3', 'c3', 't3', 'notes/copy.md-5-[thinking] SECRET-E I should look.\n'
                   'notes/copy.md:6:SECRET-F the fix needs C319.'),
            call('c4', 'r3', 't4', 'echo done'),
            result('r4', 'c4', 't4', 'done'),
        ])
        self.assertNotIn('SECRET', out)
        self.assertIn('notes/a.md:2:C319 is open.', out)
        self.assertIn('done', out)

    def test_a_line_of_a_read_after_its_first_record_is_no_thought_for_matching_one(self):
        text = ('## user\nTask\n\n## assistant\n[thinking] SECRET-A, and the guard closes with\nSECRET-B\nfi\n\n'
                '## user\n[tool result] if x; then\nfi\n')
        handover = self.rendering(text)
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', f"cat {self.path('r.md')}"),
            result('r1', 'c1', 't1', unmarked(text)),
        ])
        self.assertNotIn('SECRET', out)
        self.assertIn('if x; then\nfi', out)

    def test_a_numbered_slice_of_a_gone_rendering_keeps_what_earlier_reads_show_is_no_thinking(self):
        text = '## user\nTask line 1\nTask line 2\n[thinking] SECRET-A starts\nSECRET-B\nSECRET-C\n'
        handover = self.rendering(text)
        lines = text.split('\n')

        def read(tool_id, parent, offset, limit):
            numbered = '\n'.join(f'{offset + i:6}\t{line}' for i, line in enumerate(lines[offset - 1:offset - 1 + limit]))
            return [assistant(f'c{tool_id}', parent, [{'type': 'tool_use', 'id': tool_id, 'name': 'Read', 'input': {
                        'file_path': self.path('r.md'), 'offset': offset, 'limit': limit}}]),
                    result(f'r{tool_id}', f'c{tool_id}', tool_id, numbered)]
        records = [user('u1', None, handover)]
        # In order, then past a gap of lines that no read shows
        records += read('t1', 'u1', 1, 1)
        records += read('t2', 'rt1', 2, 2)
        records += read('t3', 'rt2', 6, 1)
        os.remove(self.path('r.md'))
        out = self.render(records)
        self.assertIn('Task line 1', out)
        self.assertIn('Task line 2', out)
        self.assertNotIn('SECRET', out)

    def test_a_read_by_the_file_name_alone_shows_no_thinking(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nThe answer\n'
        handover = self.rendering(text)
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', f'cd {self.folder.name} && cat r.md'),
            result('r1', 'c1', 't1', unmarked(text)),
        ])
        self.assertNotIn('SECRET', out)
        self.assertIn('The answer', out)

    def test_a_read_by_a_relative_path_or_of_a_saved_output_by_its_name_shows_no_thinking(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nThe answer\n'
        handover = self.rendering(text)
        folder = os.path.basename(self.folder.name)
        saved = self.path('x9.txt')
        wrapper = (f'<persisted-output>\nOutput too large. Full output saved to: {saved}\n\n'
                   'Preview (first 2KB):\n## user\nTask\n...\n</persisted-output>')
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', f'cd {self.folder.name} && cat ./r.md'),
            result('r1', 'c1', 't1', unmarked(text)),
            call('c2', 'r1', 't2', f'cd {os.path.dirname(self.folder.name)} && cat {folder}/r.md'),
            result('r2', 'c2', 't2', unmarked(text)),
            call('c3', 'r2', 't3', f'cat {self.path("r.md")} {self.path("r.md")}'),
            result('r3', 'c3', 't3', wrapper),
            call('c4', 'r3', 't4', f'cd {self.folder.name} && tail -n +6 x9.txt'),
            result('r4', 'c4', 't4', '\n'.join(text.split('\n')[5:])),
            call('c5', 'r4', 't5', f'R={self.folder.name} && cat "$R/r.md"'),
            result('r5', 'c5', 't5', unmarked(text)),
            call('c6', 'r5', 't6', f'cd {self.path("sub")} && cat ../r.md'),
            result('r6', 'c6', 't6', unmarked(text)),
        ])
        self.assertNotIn('SECRET', out)
        self.assertIn('The answer', out)

    def test_a_read_by_a_path_that_the_shell_gives_or_through_a_link_shows_no_thinking(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nThe answer\n'
        handover = self.rendering(text)
        folder, link = self.folder.name, self.folder.name + '-link'
        os.symlink(folder, link)
        self.addCleanup(os.remove, link)
        # Each names no folder of the rendering, as a `cd` to it may come in an earlier call
        commands = ['cat "$R"/r.md', 'cat "${R}"/r.md', f'cat "{folder}"/r.md', 'cat $(pwd)/r.md', 'cat `pwd`/r.md',
                    f'cat {folder}/./r.md', f'cat {link}/r.md', 'F=r.md && cat "$F"',
                    f'cd {self.path("sub")} && cat ../a/../r.md', f'cat ~/{os.path.basename(folder)}/r.md',
                    f'curl -s file://{self.path("r.md")}', 'cat "$R"/*.md', 'cat $R/*',
                    'grep -h -A1 starts "$R"/*.md', 'cat $(pwd)/*.md', 'cat `pwd`/*.md', 'grep -rh -A1 starts "$R"',
                    'grep -rh -A1 starts "$R"/', 'find "${R}" -name "*.md" -exec cat {} +',
                    'rg -N --no-filename -A1 starts "$R"', 'grep -Rh -A1 starts "$R"',
                    'grep --recursive -h -A1 starts "$R"', 'grep -rh -A1 starts "$P/rend"',
                    'grep -rh -A1 starts "$P"/rend', 'grep -rh -A1 starts "$P/rend/"',
                    'find "$P/rend" -name "*.md" -exec cat {} +', 'rg -N --no-filename -A1 starts "$P/rend"',
                    'grep -rh -A1 starts $(pwd)', 'grep -rh -A1 starts `pwd`', 'echo "$(grep -rh -A1 starts "$R")"',
                    'cat $(pwd)/sub/*.md', 'grep -rh -A1 starts notes/$N', f'grep -rh -A1 starts {folder}/$N',
                    'grep -rh -A1 starts ~/$N', 'grep -rh -A1 starts ~', 'grep -rhE -A1 "starts|nothing" "$R"',
                    "rg -I -A1 'starts|nothing' $(pwd)", 'grep -rh -A1 starts notes --include=$X',
                    'sh -c "grep -rh -A1 starts $R"', "bash -c 'cat $R/r.md'", "bash -c 'cat $R/*.md'",
                    "bash -lc 'cat $R/r.md'", "bash -lc 'cat $R/*.md'", "sh -ec 'cat $R/r.md'",
                    "bash <<'EOF'\ncat $R/r.md\nEOF", "bash <<'EOF'\ncat $R/*.md\nEOF",
                    'bash -c "cat \\$R/r.md"', 'bash -c "cat \\$R/*.md"', 'sh -c "grep -rh -A1 starts \\"\\$R\\""',
                    'bash <<EOF\ncat \\$R/r.md\nEOF', 'bash <<EOF\ncat \\$R/*.md\nEOF',
                    "bash -s <<'EOF'\ncat $R/r.md\nEOF", "bash <<'EOF' 2>&1 | tail -5\ncat $R/r.md\nEOF",
                    "bash <<'EOF'\ncat $R/r.md", "bash <<< 'cat $R/r.md'", "bash -o pipefail -c 'cat $R/r.md'",
                    "bash -O extglob -c 'cat $R/r.md'", "bash --rcfile /dev/null -c 'cat $R/r.md'",
                    "\\bash -c 'cat $R/r.md'", 'git commit -m "use bash <<EOF here"\nbash -c \'cat $R/r.md\'',
                    'bash -c "cat \\`pwd\\`/r.md"', "echo -n 'cat $R/r.md' | bash",
                    "echo 'cat $R/r.md' | bash > out.txt", "bash &> /tmp/log.txt -c 'cat $R/r.md'",
                    "bash &>> /tmp/log.txt <<< 'cat $R/r.md'", "echo 'cat $R/r.md' | bash >> /tmp/log.txt 2>&1",
                    "bash >> /tmp/log.txt <<'EOF'\ncat $R/r.md\nEOF", "bash -s<<<'cat $R/r.md'",
                    "echo 'grep -rh -A1 starts $R' | bash < notes.txt", "echo 'cat $R/r.md' | bash >log<notes.txt",
                    "echo 'cat $R/r.md' | bash >log&>/dev/null"]
        records, parent = [user('u1', None, handover)], 'u1'
        for i, command in enumerate(commands):
            records += [call(f'c{i}', parent, f't{i}', command), result(f'r{i}', f'c{i}', f't{i}', unmarked(text))]
            parent = f'r{i}'
        out = self.render(records, env={'HOME': os.path.dirname(folder)})
        self.assertNotIn('SECRET', out)
        self.assertEqual(out.count('The answer'), len(commands))

    def test_another_file_of_a_renderings_name_is_no_read_of_it(self):
        text = ('## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\nSECRET-C\n\n'
                '## assistant\nThe answer\n\n## user\nNext\n')
        handover = self.rendering(text)
        docs = [f'Docs line {i}' for i in range(1, 13)]

        def read(tool_id, parent, path, lines):
            numbered = '\n'.join(f'{1 + i:6}\t{line}' for i, line in enumerate(lines[:12]))
            return [assistant(f'c{tool_id}', parent, [{'type': 'tool_use', 'id': tool_id, 'name': 'Read', 'input': {
                        'file_path': path, 'offset': 1, 'limit': 12}}]),
                    result(f'r{tool_id}', f'c{tool_id}', tool_id, numbered)]
        # The other file's numbered lines would show the rendering's thinking as no thinking
        records = [user('u1', None, handover)]
        records += read('t1', 'u1', self.path('r.md'), text.split('\n'))
        records += read('t2', 'rt1', '/repo/docs/r.md', docs)
        records += [call('c3', 'rt2', 't3', f"sed -n '6,7p' {self.path('r.md')}"),
                    result('r3', 'c3', 't3', 'SECRET-B\nSECRET-C\n'),
                    call('c4', 'r3', 't4', 'cat /repo/docs/r.md ../r.md.bak'),
                    result('r4', 'c4', 't4', 'Docs line 1\nDocs line 2\n'),
                    call('c5', 'r4', 't5', 'cd /repo && cat docs/r.md'),
                    result('r5', 'c5', 't5', 'Docs line 3\nDocs line 4\n'),
                    call('c6', 'r5', 't6', 'cd /repo && cat xr.md'),
                    result('r6', 'c6', 't6', 'Docs line 5\nDocs line 6\n')]
        self.assertNotIn('SECRET', self.render(records))
        os.remove(self.path('r.md'))
        out = self.render(records)
        self.assertNotIn('SECRET', out)
        for shown in ('Docs line 1\nDocs line 2', 'Docs line 3\nDocs line 4', 'Docs line 5\nDocs line 6'):
            self.assertIn(shown, out)

    def test_a_read_of_a_rendering_named_through_a_link_by_its_own_folder_shows_no_thinking(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nThe answer\n'
        self.rendering(text)
        folder, link = self.folder.name, self.folder.name + '-link'
        os.symlink(folder, link)
        self.addCleanup(os.remove, link)
        out = self.render([
            user('u1', None, f'The file {link}/r.md is your previous live context.'),
            call('c1', 'u1', 't1', f'cat {folder}/r.md'),
            result('r1', 'c1', 't1', unmarked(text)),
            call('c2', 'r1', 't2', f'cd {os.path.dirname(folder)} && cat {os.path.basename(link)}/r.md'),
            result('r2', 'c2', 't2', unmarked(text)),
        ])
        self.assertNotIn('SECRET', out)
        self.assertEqual(out.count('The answer'), 2)

    def test_a_relative_slice_of_another_file_of_a_renderings_name_is_no_read_of_it(self):
        text = ('## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\nSECRET-C\n\n'
                '## assistant\nThe answer\n\n## user\nNext\n')
        handover = self.rendering(text)
        docs = '\n'.join(f'Docs line {i}' for i in range(1, 13)) + '\n'
        # The other file's lines, taken for lines 1 to 12 of the rendering, would show its thinking
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', f"sed -n '1,12p' {self.path('r.md')}"),
            result('r1', 'c1', 't1', text),
            call('c2', 'r1', 't2', "cd /repo && sed -n '1,12p' docs/r.md"),
            result('r2', 'c2', 't2', docs),
            call('c3', 'r2', 't3', f"sed -n '6,7p' {self.path('r.md')}"),
            result('r3', 'c3', 't3', 'SECRET-B\nSECRET-C\n'),
        ])
        self.assertNotIn('SECRET', out)
        self.assertIn('Docs line 12', out)

    def test_a_grep_of_another_file_of_a_renderings_name_keeps_its_lines(self):
        text = '## user\nGo\n\n## assistant\n[thinking] SECRET-A starts\nRun the tests.\n\n## assistant\nDone\n'
        handover = self.rendering(text)
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', 'grep -rn tests /repo'),
            result('r1', 'c1', 't1', '/repo/docs/r.md:2:Run the tests.\n'),
            call('c2', 'r1', 't2', f'grep -rn tests {self.folder.name}'),
            result('r2', 'c2', 't2', f"{self.path('r.md')}:6:Run the tests.\n"),
        ])
        self.assertIn('/repo/docs/r.md:2:Run the tests.', out)
        self.assertNotIn(f"{self.path('r.md')}:6:", out)

    def test_a_grep_or_two_slices_of_a_rendering_show_no_thinking_that_they_start_inside(self):
        text = ('## user\nTask about X\n\n## assistant\n[thinking] SECRET-A first\nSECRET-B second\nfi\n'
                'SECRET-C about X again\n\n## assistant\nDone\nfi\n\n## user\nif x; then\nfi\n')
        handover = self.rendering(text)
        lines = text.split('\n')
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', f"grep -B1 X {self.path('r.md')}"),
            result('r1', 'c1', 't1', '## user\nTask about X\n--\nSECRET-B second\nSECRET-C about X again\n'),
            call('c2', 'r1', 't2', f"head -n 4 {self.path('r.md')}; tail -n 9 {self.path('r.md')}"),
            result('r2', 'c2', 't2', '\n'.join(lines[:4] + lines[-10:])),
        ])
        self.assertNotIn('SECRET', out)
        # A line that the rendering shows outside its thinking too is no thought
        self.assertIn('Done\nfi', out)

    def test_a_grep_that_lists_a_renderings_lines_after_its_path_shows_no_thinking(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'SECRET-B the fix needs C319.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        path = self.path('r.md')
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', f'grep -rn -A1 C319 {self.folder.name}'),
            result('r1', 'c1', 't1', f'{path}:2:Fix C319 now.\n{path}-3-\n--\n{path}:5:[thinking] SECRET-A I should '
                   f'look at C319.\n{path}-6-SECRET-B the fix needs C319.\n--\n{path}:9:Done with C319.\n'),
            call('c2', 'r1', 't2', f'cd {self.folder.name} && rg C319 .'),
            result('r2', 'c2', 't2', './r.md:Fix C319 now.\n./r.md:[thinking] SECRET-A I should look at C319.\n'),
            # With the color and erase codes that grep puts around the path,
            # the number and the match
            call('c3', 'r2', 't3', f'grep --color=always -rn C319 {os.path.dirname(self.folder.name)}/'),
            result('r3', 'c3', 't3', ''.join(
                f'\x1b[35m\x1b[K{path}\x1b[m\x1b[K\x1b[36m\x1b[K:\x1b[m\x1b[K\x1b[32m\x1b[K{number}\x1b[m\x1b[K'
                f'\x1b[36m\x1b[K:\x1b[m\x1b[K' + line.replace('C319', '\x1b[01;31m\x1b[KC319\x1b[m\x1b[K') + '\n'
                for number, line in ((6, 'SECRET-B the fix needs C319.'), (9, 'Done with C319.')))),
        ])
        self.assertNotIn('SECRET', out)
        self.assertIn(f'{path}:2:Fix C319 now.', out)
        self.assertIn(f'{path}:9:Done with C319.', out)
        self.assertIn('./r.md:Fix C319 now.', out)

    def test_a_grep_of_a_gone_renderings_folder_shows_no_line_that_opens_a_passage(self):
        handover = self.rendering('## user\nFix C319.\n\n## assistant\nDone\n')
        os.remove(self.path('r.md'))
        path = self.path('r.md')
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', f'grep -rn -B1 C319 {self.folder.name}'),
            result('r1', 'c1', 't1', f'{path}-1-## user\n{path}:2:Fix C319.\n--\n{path}-4-## assistant\n'
                   f'{path}:5:[thinking] SECRET-A I should look at C319.\n'),
        ])
        self.assertNotIn('SECRET', out)
        self.assertIn(f'{path}:2:Fix C319.', out)

    def test_a_grep_of_a_gone_renderings_folder_shows_no_line_of_a_passage_after_the_one_that_opens_it(self):
        handover = self.rendering('## user\nFix C319.\n\n## assistant\nDone\n')
        os.remove(self.path('r.md'))
        path, (parent, name) = self.path('r.md'), os.path.split(self.folder.name)
        # Each lists lines of a passage that no read showed, after a record that it lists,
        # as a gone rendering's lines before the first one are lost anyway,
        # the last two after a gap or with no numbers
        for command, listing in (
                (f"grep -rn -A1 -e '## user' -e C319 {self.folder.name}",
                 f'{path}:1:## user\n{path}:2:Fix C319.\n{path}-3-\n--\n'
                 f'{path}:5:[thinking] SECRET-A I should look at C319.\n{path}-6-SECRET-B the fix needs care.\n'),
                (f"grep -rn -e '## user' -e C319 {self.folder.name}", f'{path}:1:## user\n{path}:2:Fix C319.\n'
                 f'{path}:5:[thinking] SECRET-A I should look at C319.\n{path}:6:SECRET-B the fix needs C319.\n'),
                (f"cd {parent} && grep -rn -e '## user' -e C319 {name}", f'{name}/r.md:1:## user\n'
                 f'{name}/r.md:2:Fix C319.\n{name}/r.md:5:[thinking] SECRET-A I should look at C319.\n'
                 f'{name}/r.md:7:SECRET-C at C319.\n'),
                (f"cd {self.folder.name} && rg -e '## user' -e C319", 'r.md:## user\nr.md:Fix C319.\n'
                 'r.md:[thinking] SECRET-A at C319.\nr.md:SECRET-B at C319.\n')):
            out = self.render(self.chain(handover, [(command, listing)]))
            self.assertNotIn('SECRET', out)
            self.assertIn('Fix C319.', out)

    def test_a_call_that_names_a_renderings_folder_shows_no_thinking(self):
        # Line 7 is no thought, as the rendering shows it outside its thinking too
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'SECRET-B the fix needs C319.\nDone with C319.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        folder = self.folder.name
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', f'grep -rh C319 {folder}'),
            result('r1', 'c1', 't1', 'SECRET-B the fix needs C319.\n'),
            call('c2', 'r1', 't2', f'rg --heading -n C319 {folder}/'),
            result('r2', 'c2', 't2', f"{self.path('r.md')}\n2:Fix C319 now.\n6:SECRET-B the fix needs C319.\n"
                   '10:Done with C319.\n'),
            call('c3', 'r2', 't3', f'cat {folder}/*.md'),
            result('r3', 'c3', 't3', text),
            call('c4', 'r3', 't4', f'cat {folder}/other.txt'),
            result('r4', 'c4', 't4', 'SECRET-B the fix needs C319.\n'),
        ])
        self.assertEqual(out.count('SECRET'), 1)
        self.assertIn('10:Done with C319.', out)
        # The `cat` shows only line 10 of the two, as a read of the rendering does
        self.assertEqual(out.count('Done with C319.'), 2)
        self.assertIn('[tool result] SECRET-B the fix needs C319.', out)

    def test_a_call_that_names_a_rendering_and_its_folder_shows_no_thinking_of_another_rendering_there(self):
        handover = self.rendering('## user\nFix C319 now.\n\n## assistant\nDone with C319.\n')
        # The transcript names no other rendering
        with open(self.path('rw-b.md'), 'w') as file:
            file.write('## user\nReview it.\n\n## assistant\n[thinking] OTHER-A I should look.\n'
                       'OTHER-B C319 needs care.\nOTHER-C more on C319.\n\n## assistant\nFine.\n')
        listing = 'Fix C319 now.\nDone with C319.\nOTHER-B C319 needs care.\nOTHER-C more on C319.\n'
        out = self.render(self.chain(handover, [
            (f"grep -h C319 {self.path('r.md')} {self.folder.name}/*.md", listing)]))
        self.assertNotIn('OTHER', out)
        self.assertIn('Done with C319.', out)

    def test_a_read_of_a_renderings_folder_by_a_relative_path_shows_no_thinking(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'SECRET-B the fix needs C319.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        parent, name = os.path.split(self.folder.name)
        listing = 'SECRET-B the fix needs C319.\n'
        # The last one as after a `cd` in an earlier call
        for command, output in ((f'cd {parent} && cat {name}/*.md', text), (f'cd {parent} && cat {name}/*', text),
                                (f'cd {parent} && grep -rh needs {name}', listing),
                                (f'grep -rh needs {name}/', listing)):
            out = self.render(self.chain(handover, [(command, unmarked(output))]))
            self.assertNotIn('SECRET', out)

    def test_a_read_of_a_renderings_folder_by_a_glob_by_a_tilde_or_through_a_link_shows_no_thinking(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nThe answer\n'
        handover = self.rendering(text)
        parent, name = os.path.split(self.folder.name)
        os.symlink(self.folder.name, self.folder.name + '-link')
        self.addCleanup(os.remove, self.folder.name + '-link')
        for command, output in ((f'cat {self.folder.name}/r?.md', text), (f'cat {self.folder.name}/[r]*', text),
                                (f'grep -rh -A1 starts ~/{name}', '[thinking] SECRET-A starts\nSECRET-B\n'),
                                (f'cd {parent} && cat {name}-link/r.md', text)):
            out = self.render(self.chain(handover, [(command, unmarked(output))]), env={'HOME': parent})
            self.assertNotIn('SECRET', out)

    def test_a_read_of_a_renderings_folder_keeps_the_lines_after_a_passage_that_no_passage_holds(self):
        # The last record ends in a passage, as one whose thinking comes before a tool call does
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'SECRET-B the fix needs C319.\n\n## assistant\nDone with C319.\n\n## assistant\n'
                '[thinking] SECRET-C one more look at C319.\n[tool call Bash] {"command": "ls"}\n')
        notes = 'Note: C319 is fixed in v2.\nNote: C319 needs a test.\n'
        handover = self.rendering(text)
        with open(self.path('zz-notes.txt'), 'w') as file:
            file.write(notes)
        listing = ('Fix C319 now.\n[thinking] SECRET-A I should look at C319.\nSECRET-B the fix needs C319.\n'
                   'Done with C319.\n[thinking] SECRET-C one more look at C319.\n' + notes)
        commands = [f'grep -rh C319 {self.folder.name}', f'cat {self.folder.name}/*']
        # Each shows the first passage without its `[thinking] ` line
        out = self.render(self.chain(handover, list(zip(commands, (unmarked(listing, 1), unmarked(text + notes, 1))))))
        self.assertNotIn('SECRET', out)
        self.assertEqual(out.count('Done with C319.'), 2)
        self.assertEqual(out.count(notes.strip()), 2)
        # With the rendering gone, its passages may hold any line after them
        os.remove(self.path('r.md'))
        self.assertNotIn('SECRET', self.render(self.chain(handover, list(zip(commands, (listing, text + notes))))))

    def test_a_command_run_in_a_renderings_folder_is_no_read_of_it_unless_it_names_the_folder(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\nRun the tests.\n'
                'SECRET-B the fix needs C319.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        checks = 'Checking...\nRun the tests.\n3:Run the tests.\nAll good.\n'
        # The second prints the rendering's name alone on its line, as `ls` does,
        # listing no line under it,
        # and so do the third, after an `rg` whose pattern holds `--heading`,
        # and the fourth, after a `find` of a folder inside it
        out = self.render(self.chain(handover, [
            (f'cd {self.folder.name} && python3 check.py', checks),
            (f'cd {self.folder.name} && ls && python3 check.py', 'r.md\n' + checks),
            (f"cd {self.folder.name} && rg 'a --heading' notes.txt; ls && python3 check.py", 'r.md\n' + checks),
            (f'cd {self.folder.name} && find tests -name x.txt; ls && python3 check.py', 'r.md\n' + checks),
            (f'cd {self.folder.name} && grep -rh C319 .',
             'Fix C319 now.\nSECRET-B the fix needs C319.\nDone with C319.\n')]))
        self.assertIn('[tool result] ' + checks.strip(), out)
        self.assertEqual(out.count('[tool result] r.md\n' + checks.strip()), 3)
        self.assertNotIn('SECRET', out)
        self.assertIn('Done with C319.', out)

    def test_a_listing_by_heading_or_a_read_after_two_cds_in_a_renderings_folder_shows_no_thinking(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'SECRET-B the fix needs C319.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        parent, name = os.path.split(self.folder.name)
        for command, output in ((f'cd {self.folder.name} && rg --heading -n C319',
                                 'r.md\n2:Fix C319 now.\n5:[thinking] SECRET-A I should look at C319.\n'
                                 '6:SECRET-B the fix needs C319.\n9:Done with C319.\n'),
                                (f'cd {parent} && cd {name} && cat *.md', unmarked(text))):
            out = self.render(self.chain(handover, [(command, output)]))
            self.assertNotIn('SECRET', out)
            self.assertIn('Done with C319.', out)

    def test_a_listing_by_heading_shows_no_thinking_whichever_flags_ask_for_it(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'SECRET-B the fix needs C319.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        listing = 'r.md\n6:SECRET-B the fix needs C319.\n9:Done with C319.\n'
        # A flag after a pattern that quotes hold with a `|` in it,
        # or after a quote that pairs with none,
        # then `-p` or `--pretty` with its colors off, and `-p` with them on,
        # coloring the path, each number and each match
        colored = ('\x1b[0m\x1b[35mr.md\x1b[0m\n\x1b[0m\x1b[32m6\x1b[0m:SECRET-B the \x1b[0m\x1b[1m\x1b[31mfix\x1b[0m '
                   'needs C319.\n\x1b[0m\x1b[32m9\x1b[0m:Done with C319.\n')
        for flags, output in (("'fix|Done' --heading -n", listing), ("--heading 'fix|Done' -n", listing),
                              ('"fix|Done" --heading -n', listing), ("C319\\'s --heading -n", listing),
                              ("--heading C319\\'s -n", listing), ('C319\\"s --heading -n', listing),
                              ("-p --color never 'fix|Done'", listing), ("--pretty --color never 'fix|Done'", listing),
                              ("-p 'fix|Done'", colored)):
            out = self.render(self.chain(handover, [(f'cd {self.folder.name} && rg {flags}', output)]))
            self.assertNotIn('SECRET', out)
            self.assertIn('Done with C319.', out)

    def test_a_read_of_a_renderings_folder_shows_no_thinking_of_another_rendering_there(self):
        handover = self.rendering('## user\nFix C319 now.\n\n## assistant\nDone with C319.\n')
        # The transcript names no other rendering
        other = ('## user\nReview it.\n\n## assistant\n[thinking] OTHER-A I should look.\n'
                 'OTHER-B C319 needs care.\nOTHER-C more on C319.\n\n## assistant\nFine.\n')
        with open(self.path('rw-b.md'), 'w') as file:
            file.write(other)
        listing = 'OTHER-B C319 needs care.\nOTHER-C more on C319.\n'
        # A read of all of it shows it without its `[thinking] ` line,
        # as a slice that starts inside its passage does
        inside = unmarked(other)
        by_path = ''.join(f"{self.path('rw-b.md')}:{line}\n" for line in listing.split('\n')[:2])
        # Then a slice of it inside a passage, from its folder,
        # and from the folder above by its path and after a `cd` to it,
        # a listing of it from the folder above, which names it in the result alone,
        # a read of whole folders that gives none or `.` after a `cd` to the folder above,
        # or none after one to its own folder, the first with a pattern that quotes hold,
        # a redirection, flags' values, long ones too, two `-e` patterns, a `find` test
        # in parentheses or after a `!`, a `grep` that reads a pipe, a flag that lists files,
        # an `rg` that reads a pipe and gives `.`, one after a `||`,
        # one after a `<` of another command, and one in code that another shell runs,
        # also after a `cd` elsewhere and other such code, or after quotes and before a `cd`,
        # reads in such code, after flags, in double quotes with escapes or quotes, in a heredoc,
        # one with no closing word or after a flag, in an `echo` or a heredoc piped to a shell,
        # in a here-string, in such code that such code holds, one before a `cd` in that code,
        # one after a flag's value, after a backslash before the shell's name,
        # after a heredoc or a `-c` that quotes, a comment or a heredoc hold,
        # one after a `cd` that escaped quotes hold in double-quoted code,
        # and one in a heredoc whose word no quotes hold, after a backslash too,
        # whose first line goes on, or that holds its word inside a line,
        # code after a shell's flag's value, one that starts with a digit too or holds a `$(`,
        # or in a `$(` with a blank in it, or after one that a `;`, `&&`, `||`, `|` or `)` ends,
        # or after a flag given no value before a `;`, `&` or `|` or a line break,
        # its flags, `--` too, or a redirection, `&>`, `>>` and `<` too,
        # in a pipe to a shell after its flags, `-` too, a path or a redirection, `<` too,
        # or after `echo`'s flags,
        # in a pipe that a `)`, a `&>`, a `;`, a `&&` or a `&` follows,
        # or whose `|` no blank follows, or a line break, a backslash before it too,
        # which a heredoc's pipe takes only after a backslash, in a `|&`,
        # in a pipe to a shell after a backslash before its name, or after `sudo`, `env`,
        # `timeout <n>`, `nohup`, `nice`, `stdbuf`, `command -p`, `time`, `exec` or a variable's
        # assignment, with their flags, `--` too, and the values of those that take one,
        # one that starts with a `-` or holds a `$(` with a blank too, at a cluster's end,
        # after a long one or in the cluster's rest, or after two of them or a redirection,
        # in a pipe to a shell before a heredoc, a here-string, a `<>` or a `< <(`,
        # with a backslash and a line break, which the shell drops,
        # between any two words of such code, before its `|`, after a redirection's operator,
        # between a `<` and its `<(`, after `cat` before its heredoc, or at its end too,
        # one right before a blank or right after a redirection's operator or a `<` too,
        # or with a bare line break after that `cat`, which leaves the heredoc no command,
        # as zsh hands every heredoc with no command to its NULLCMD,
        # or with a blank that a backslash escapes in a flag's value or in a redirection's file,
        # after a line that ends in a `>`, as a comment's can,
        # in a here-string after flags or with no blank, three levels deep, also in heredocs,
        # in an escaped backtick in double quotes or in a heredoc whose word no quotes hold,
        # after an escaped `"` in such a heredoc, and of a folder split by an escaped line break
        # in double quotes or in such a heredoc,
        # one after a backtick's code that double quotes hold, and one with such code before it,
        # one of any folder after a `cd` to one not known, and one of the folder above
        # with a `|`, a `\|` or a `;` that quotes hold in its pattern, by a glob under it,
        # by `~`, in quotes, after a `cd` that a text follows or before a `cd` elsewhere,
        # through a link, and of the root folder,
        # and reads of the newest file of its folder,
        # which name it nowhere, entered as `<folder>/`, in a subshell, by a variable, by `pushd`,
        # and in code that another shell runs
        folder, tail = self.folder.name, 'cat r.md && ls -t | sed -n 1p | xargs tail -n 5'
        newest = 'Fix C319 now.\n' + other.split('\n', 5)[5]
        above, link = os.path.dirname(folder), folder + '-up'
        os.symlink(above, link)
        self.addCleanup(os.remove, link)
        for command, output in ((f'grep -rh C319 {folder}', listing), (f'grep -rh C319 {above}', listing),
                                (f'cd {above} && grep -rh C319 .', listing), (f'cd {above} && grep -rh C319', listing),
                                (f'cd {above} && rg -N --no-filename C319', listing),
                                (f"cd {above} && find -name '*.md' -exec cat {{}} +", inside),
                                (f'cd {above} && find -type f -exec cat {{}} +', inside),
                                (f"cd {above} && grep -rh 'C319 needs'", listing),
                                (f'cd {above} && grep -rh C319 2>/dev/null', listing),
                                (f'cd {above} && grep -rh C319 2> /dev/null', listing),
                                (f'cd {above} && grep -rh -A 1 C319', listing),
                                (f'cd {above} && grep -rhA 1 C319', listing),
                                (f"cd {above} && grep -rh --include '*.md' C319", listing),
                                (f'cd {above} && grep -rh C319 --exclude-dir notes', listing),
                                (f'cd {above} && rg -I --max-depth 3 C319', listing),
                                (f"cd {above} && find '(' -name '*.md' ')' -exec cat {{}} +", inside),
                                (f"cd {above} && rg -N --no-filename -g '*.md' C319", listing),
                                (f'cd {above} && rg -N --no-filename -t md C319', listing),
                                (f'cd {above} && grep -rh -e C319 -e nothing', listing),
                                (f"cd {above} && find \\( -name '*.md' -o -name '*.txt' \\) -exec cat {{}} +", inside),
                                (f"cd {above} && find ! -name '*.txt' -type f -exec cat {{}} +", inside),
                                (f'cd {above} && cat notes.txt | grep -rh C319', listing),
                                (f'cd {above} && cat notes.txt | rg C319 .', listing),
                                (f"bash -c 'grep -rh C319 {above}'", listing),
                                (f"eval 'grep -rh C319 {above}'", listing),
                                (f'echo "`grep -rh C319 {above}`"', listing),
                                (f"bash -c 'cd {above} && grep -rh C319 .'", listing),
                                (f'cd {above} && true || rg C319', listing),
                                (f'wc -l < notes.txt; cd {above} && rg C319', listing),
                                (f'cd {above} && rg --files-with-matches C319 | xargs cat', inside),
                                (f'cd {above} && grep -r --files-with-matches C319 | xargs cat', inside),
                                (f'cd {above} && rg --files-without-match nothing | xargs cat', inside),
                                (f"cd {above} && bash -c 'grep -rh C319 .'", listing),
                                (f'cd {above} && sh -c "grep -rh C319 ."', listing),
                                (f"cd {above} && eval 'grep -rh C319 .'", listing),
                                (f"cd /usr && echo {'a' * 80} && bash -c 'true' && cd {above}"
                                 " && bash -c 'grep -rh C319 .'", listing),
                                (f'''cd {above} && echo "{"'" * 40}" && bash -c 'grep -rh C319 .'; cd /usr''', listing),
                                (f"cd {above} && bash -c 'grep -rh C319'", listing),
                                (f"cd \"$X\" && bash -c 'grep -rh C319 sub'", listing),
                                (f"bash -x -c 'grep -rh C319 {above}'", listing),
                                (f"bash -lc 'grep -rh C319 {above}'", listing),
                                (f"bash --login -c 'grep -rh C319 {above}'", listing),
                                (f"zsh -fc 'grep -rh C319 {above}'", listing),
                                (f"bash -ce 'grep -rh C319 {above}'", listing),
                                (f"zsh -c 'grep -rh C319 {above}'", listing),
                                (f"dash -c 'grep -rh C319 {above}'", listing),
                                (f'bash -c "grep -rh \\"C319\\" {above}"', listing),
                                (f'bash -c "grep -rh \'C319\' {above}"', listing),
                                (f"bash <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash <<'EOF'\ngrep -rh C319 {above}", listing),
                                (f"bash -s <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | bash", listing),
                                (f"cat <<'EOF' | bash\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash <<< 'grep -rh C319 {above}'", listing),
                                (f"bash -o pipefail <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash --rcfile /dev/null <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash -O extglob <<< 'grep -rh C319 {above}'", listing),
                                (f"bash --init-file /dev/null -c 'grep -rh C319 {above}'", listing),
                                (f"bash 2>&1 -c 'grep -rh C319 {above}'", listing),
                                (f"bash 2>/dev/null <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash 2>&1 <<< 'grep -rh C319 {above}'", listing),
                                (f"bash -s <<< 'grep -rh C319 {above}'", listing),
                                (f"bash <<<'grep -rh C319 {above}'", listing),
                                (f"echo 'grep -rh C319 {above}' | bash -o pipefail", listing),
                                (f"echo 'grep -rh C319 {above}' | bash -s", listing),
                                (f"echo 'grep -rh C319 {above}' | /bin/bash", listing),
                                (f"echo 'grep -rh C319 {above}' | bash 2>&1", listing),
                                (f"echo 'grep -rh C319 {above}' | bash > /tmp/x.log", listing),
                                (f"echo 'grep -rh C319 {above}' | bash 2>&1 | tail -5", listing),
                                (f"echo 'grep -rh C319 {above}' | 2>&1 bash", listing),
                                (f"echo -n 'grep -rh C319 {above}' | bash", listing),
                                (f"cat <<'EOF' | bash -s\ngrep -rh C319 {above}\nEOF", listing),
                                (f"cat <<'EOF' | /bin/sh\ngrep -rh C319 {above}\nEOF", listing),
                                (f"cat <<'EOF' | bash 2>&1\ngrep -rh C319 {above}\nEOF", listing),
                                (f'''bash -c "sh -c 'eval \\"grep -rh C319 {above}\\"'"''', listing),
                                (f'''bash -c "bash -c \\"bash -c 'grep -rh C319 {above}'\\""''', listing),
                                (f"echo -e 'grep -rh C319 {above}' | bash", listing),
                                (f'''bash -c "bash -c 'bash -c \\"grep -rh C319 {above}\\"'"''', listing),
                                (f"bash <<'A'\nbash <<'B'\nbash -c 'grep -rh C319 {above}'\nB\nA", listing),
                                (f"bash -euo pipefail <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash 2>&1 <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash -o pipefail <<< 'grep -rh C319 {above}'", listing),
                                (f"cat <<'EOF' | bash -o pipefail\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash --rcfile 1.rc -c 'grep -rh C319 {above}'", listing),
                                (f"bash --init-file 2024.rc <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | bash --rcfile 1.rc", listing),
                                (f"bash &>/dev/null <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash &>/dev/null -c 'grep -rh C319 {above}'", listing),
                                (f"echo 'grep -rh C319 {above}' | &>/dev/null bash", listing),
                                (f"echo 'grep -rh C319 {above}' | bash &>/dev/null", listing),
                                (f"echo 'grep -rh C319 {above}' | bash >> /tmp/x.log", listing),
                                (f"bash >>/tmp/x.log <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"X=$(echo 'grep -rh C319 {above}' | bash)", listing),
                                (f"(echo 'grep -rh C319 {above}' | bash)", listing),
                                (f"echo 'grep -rh C319 {above}' | bash; echo done", listing),
                                (f"cat <<'EOF' | bash; echo done\ngrep -rh C319 {above}\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | bash && echo ok", listing),
                                (f"echo 'grep -rh C319 {above}' | bash &", listing),
                                (f"echo 'grep -rh C319 {above}' |bash", listing),
                                (f"echo 'grep -rh C319 {above}' | bash -s -- --verbose", listing),
                                (f"cat <<'EOF' | bash -\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash -s -- --verbose <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash < /dev/null -c 'grep -rh C319 {above}'", listing),
                                (f"bash < /dev/null <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash < /dev/null <<< 'grep -rh C319 {above}'", listing),
                                (f"echo 'grep -rh C319 {above}' | bash < /dev/null", listing),
                                (f"cat <<'EOF' | bash < /dev/null\ngrep -rh C319 {above}\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | \\bash", listing),
                                (f"cat <<'EOF' | \\bash\ngrep -rh C319 {above}\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo bash", listing),
                                (f"cat <<'EOF' | sudo bash\ngrep -rh C319 {above}\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | env bash", listing),
                                (f"echo 'grep -rh C319 {above}' | timeout 60 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo timeout 5m bash", listing),
                                (f"echo 'grep -rh C319 {above}' |& bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo -E bash -", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo -u root bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo -s bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo --preserve-env=PATH bash", listing),
                                (f"cat <<'EOF' | sudo -E bash\ngrep -rh C319 {above}\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | env FOO=1 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env -i bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env -u HOME bash", listing),
                                (f"echo 'grep -rh C319 {above}' | FOO=1 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo env FOO=1 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | timeout -s KILL 60 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | timeout -k 5 60 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | timeout --foreground 60 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | nohup bash", listing),
                                (f"echo 'grep -rh C319 {above}' | nice -n 10 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | nice -n -5 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | nice bash", listing),
                                (f"echo 'grep -rh C319 {above}' | stdbuf -oL bash", listing),
                                (f"echo 'grep -rh C319 {above}' | stdbuf -o L bash", listing),
                                (f"echo 'grep -rh C319 {above}' | command bash", listing),
                                (f"echo 'grep -rh C319 {above}' | bash <<'EOF'\necho hi\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | bash -s <<'EOF'\necho hi\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | bash <<< 'echo hi'", listing),
                                (f"cat <<'EOF' | bash <<< 'echo hi'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | bash <>notes.txt", listing),
                                (f"echo 'grep -rh C319 {above}' | bash < <(echo 'echo hi')", listing),
                                (f"echo 'grep -rh C319 {above}' | bash -s 2>&1 <<'EOF'\necho hi\nEOF", listing),
                                (f"# usage: run <dir>\nbash -c 'grep -rh C319 {above}'", listing),
                                (f"sh -o pipefail;echo 'grep -rh C319 {above}' | bash", listing),
                                (f"sh -o pipefail;sh -c 'grep -rh C319 {above}'", listing),
                                (f"sh -o pipefail||echo 'grep -rh C319 {above}' | bash", listing),
                                (f"sh -o pipefail&&eval 'grep -rh C319 {above}'", listing),
                                (f"bash --rcfile $(mktemp) -c 'grep -rh C319 {above}'", listing),
                                (f"bash --rcfile \"$(mktemp)\" -c 'grep -rh C319 {above}'", listing),
                                (f"bash --rcfile $(mktemp) <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | bash --rcfile $(mktemp)", listing),
                                (f"sh -o pipefail&&echo 'grep -rh C319 {above}' | bash", listing),
                                (f"sh -o pipefail|echo 'grep -rh C319 {above}' | bash", listing),
                                (f"X=$(sh -o pipefail)$(echo 'grep -rh C319 {above}' | bash)", listing),
                                (f"bash -o ;echo 'grep -rh C319 {above}' | bash", listing),
                                (f"bash -o &echo 'grep -rh C319 {above}' | bash", listing),
                                (f"bash -o\necho 'grep -rh C319 {above}' | bash", listing),
                                (f"bash -O\neval 'grep -rh C319 {above}'", listing),
                                (f"bash --init-file\necho 'grep -rh C319 {above}' | bash", listing),
                                (f"bash -euo\necho 'grep -rh C319 {above}' | sh", listing),
                                (f"sh -O ;eval 'grep -rh C319 {above}'", listing),
                                (f"bash -O &eval 'grep -rh C319 {above}'", listing),
                                (f"bash -o &echo 'grep -rh C319 {above}' | sh", listing),
                                (f"bash -o |echo 'grep -rh C319 {above}' | bash", listing),
                                (f"echo 'grep -rh C319 {above}' |\nbash", listing),
                                (f"echo 'grep -rh C319 {above}' | \\\nbash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo -Eu root bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo --user root bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo -uroot bash", listing),
                                (f"echo 'grep -rh C319 {above}' | timeout --signal KILL 60 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env --unset HOME bash", listing),
                                (f"echo 'grep -rh C319 {above}' | nice --adjustment 1 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | stdbuf --output L bash", listing),
                                (f"echo 'grep -rh C319 {above}' | time bash", listing),
                                (f"echo 'grep -rh C319 {above}' | exec bash", listing),
                                (f"echo 'grep -rh C319 {above}' | exec -a foo bash", listing),
                                (f"echo 'grep -rh C319 {above}' | exec -l bash", listing),
                                (f"echo 'grep -rh C319 {above}' | exec -c bash", listing),
                                (f"echo 'grep -rh C319 {above}' | exec -- bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo --close-from 3 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo --command-timeout 60 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env 2>&1 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo -E 2>/dev/null bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo -u $(id -un) bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo -u \"$(id -un)\" bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env FOO=$(id -un) bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env -u $(echo HOME) bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env --unset=$(echo HOME) bash", listing),
                                (f"echo 'grep -rh C319 {above}' | timeout -k $(echo 5) 60 bash", listing),
                                (f"cat <<'EOF' | \\\nbash\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash --rcfile $(echo 'grep -rh C319 {above}' | bash) -c true", listing),
                                (f"echo 'grep -rh C319 {above}' \\\n  | bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo \\\n  bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env -u HOME \\\n  bash", listing),
                                (f"echo 'grep -rh C319 {above}' | bash -s \\\n  2>&1", listing),
                                (f"bash \\\n  -c 'grep -rh C319 {above}'", listing),
                                (f"cat <<'EOF' \\\n  | bash\ngrep -rh C319 {above}\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | env -u \\\n  HOME bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo \\\n  -E bash", listing),
                                (f"bash -c \\\n  'grep -rh C319 {above}'", listing),
                                (f"bash \\\n  <<< 'grep -rh C319 {above}'", listing),
                                (f"bash <<< \\\n  'grep -rh C319 {above}'", listing),
                                (f"eval \\\n  'grep -rh C319 {above}'", listing),
                                (f"echo \\\n  'grep -rh C319 {above}' | bash", listing),
                                (f"echo -n \\\n  'grep -rh C319 {above}' | bash", listing),
                                (f"bash \\\n  <<'EOF'\ngrep -rh C319 {above}\nEOF", listing),
                                (f"bash -o \\\n  pipefail -c 'grep -rh C319 {above}'", listing),
                                (f"echo 'grep -rh C319 {above}' | timeout \\\n  5 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | command \\\n  -p bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo --user \\\n  root bash", listing),
                                (f"echo 'grep -rh C319 {above}' | bash \\\n", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo -u ro\\ ot bash", listing),
                                (f"echo 'grep -rh C319 {above}' | bash 2>x\\ y", listing),
                                (f"bash --rcfile my\\ rc -c 'grep -rh C319 {above}'", listing),
                                (f"echo 'grep -rh C319 {above}' | bash > \\\nout.txt", listing),
                                (f"echo 'grep -rh C319 {above}' | bash 2> \\\n  /dev/null", listing),
                                (f"echo 'grep -rh C319 {above}' | bash < \\\n<(echo x)", listing),
                                (f"echo 'grep -rh C319 {above}' | bash < \\\n  <(true)", listing),
                                (f"cat \\\n<<'EOF' | bash\ngrep -rh C319 {above}\nEOF", listing),
                                (f"cat\n<<'EOF' | bash\ngrep -rh C319 {above}\nEOF", listing),
                                (f"echo 'grep -rh C319 {above}' | command -- bash", listing),
                                (f"echo 'grep -rh C319 {above}' | nohup -- bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env\\\n bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo\\\n bash", listing),
                                (f"echo 'grep -rh C319 {above}' | bash 2>\\\n/dev/null", listing),
                                (f"echo 'grep -rh C319 {above}' | bash <\\\n<(echo x)", listing),
                                (f"echo 'grep -rh C319 {above}' | nohup \\\n  -- bash", listing),
                                (f"echo 'grep -rh C319 {above}' | command -p \\\n  -- bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo -iu postgres bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env -iu HOME bash", listing),
                                (f"echo 'grep -rh C319 {above}' | timeout -vk 5 60 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | sudo --group wheel bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env --chdir /tmp bash", listing),
                                (f"echo 'grep -rh C319 {above}' | timeout --kill-after 5 60 bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env -a foo bash", listing),
                                (f"echo 'grep -rh C319 {above}' | env -f x.env bash", listing),
                                (f"echo 'grep -rh C319 {above}' | command -p bash", listing),
                                (f"bash<<<'grep -rh C319 {above}'", listing),
                                (f"cat <<'EOF' | bash 2>&1 | tail -5\ngrep -rh C319 {above}\nEOF", listing),
                                (f'bash -c "echo \\`grep -rh C319 {above}\\`"', listing),
                                (f'bash <<EOF\necho \\`grep -rh C319 {above}\\`\nEOF', listing),
                                (f'bash <<EOF\necho \\"; grep -rh C319 {above}\nEOF', listing),
                                (f'bash -c "grep -rh C319 {above[:-2]}\\\n{above[-2:]}"', listing),
                                (f'bash <<EOF\ngrep -rh C319 {above[:-2]}\\\n{above[-2:]}\nEOF', listing),
                                (f'''bash -c "bash -c 'grep -rh C319 {above}'"''', listing),
                                (f'''cd {above} && bash -c "bash -c 'grep -rh C319 .'"''', listing),
                                (f"cd {above} && bash -c 'grep -rh C319 .; cd /usr'", listing),
                                (f"cd {above} && bash -c 'grep -rh C319 . && cd /usr'", listing),
                                (f"bash -o pipefail -c 'grep -rh C319 {above}'", listing),
                                (f"\\bash -c 'grep -rh C319 {above}'", listing),
                                (f'git commit -m "use bash <<EOF here"\nbash -c \'grep -rh C319 {above}\'', listing),
                                (f"# then run bash <<EOF\nbash -c 'grep -rh C319 {above}'", listing),
                                (f"echo 'bash <<EOF'\nsh -c 'grep -rh C319 {above}'", listing),
                                (f"cat > t.py <<'PY'\ns = \"bash <<'EOF'\\ncat x.txt\\nEOF\"\nPY\n"
                                 f"bash -c 'grep -rh C319 {above}'", listing),
                                (f"echo 'bash -c '; bash -c 'grep -rh C319 {above}'", listing),
                                (f'cd {above} && bash -c "echo \\"x; cd /usr\\"; grep -rh C319 ."', listing),
                                (f"bash <<'EOF'\nbash -c 'grep -rh C319 {above}'\nEOF", listing),
                                (f"cd {above} && bash -s <<'EOF'\ngrep -rh C319 .\nEOF", listing),
                                (f'cd {above} && bash <<EOF\ngrep -rh C319 .\nEOF', listing),
                                (f'cd {above} && bash <<\\EOF\ngrep -rh C319 .\nEOF', listing),
                                (f"cd {above} && bash <<'EOF' 2>&1\ngrep -rh C319 .\nEOF", listing),
                                (f"cd {above} && bash <<'EOF'\ngrep -rh C319 .", listing),
                                (f"bash <<'EOF'\necho EOF-done; grep -rh C319 {above}\nEOF", listing),
                                (f'echo "`date`"; cd {above} && grep -rh C319', listing),
                                (f'X="`pwd`"; grep -rh C319 {above}', listing),
                                (f'cd {folder} && grep -rh C319', listing), ('cd "$X" && grep -rh C319', listing),
                                ('cd "$X" && grep -rh C319 sub', listing),
                                ('cd "$(mktemp -d)" && cd .. && grep -rh C319 sub', listing),
                                (f"grep -rhE 'C319|nothing' {above}", listing), (f"grep -rh 'C319;' {above}", listing),
                                (f"grep -rh 'C319\\|nothing' {above}", listing),
                                (f'grep -rh C319 {above}/*', listing), (f'grep -rh C319 {above}/t*', listing),
                                (f'grep -rh C319 {above}/*/', listing), (f'grep -rh C319 "{above}"', listing),
                                (f'rg -N --no-filename C319 {above}/*', listing),
                                (f"find {above}/* -name '*.md' -exec cat {{}} +", inside),
                                (f'grep -rh C319 ~/{os.path.basename(above)}', listing),
                                (f'echo {"a" * 40}; cd {above} && grep -rh C319 .', listing),
                                (f'cd {above} && grep -rh C319 . && cd /usr', listing),
                                (f'cd {above} && grep -rh C319; cd /usr', listing),
                                (f'grep -rh C319 {link}', listing), ('grep -rh C319 /', listing),
                                (f'cat {folder}/*', inside),
                                (f'grep -r C319 {folder}', by_path), (f"cat {self.path('rw-b.md')}", inside),
                                (f"sed -n '6,7p' {self.path('rw-b.md')}", listing),
                                (f'grep -r C319 {os.path.dirname(folder)}/', by_path),
                                (f'cd {folder}/ && {tail}', newest), (f'(cd {folder} && {tail})', newest),
                                (f'R={folder}; cd "$R" && {tail}', newest), (f'pushd {folder} && {tail}', newest),
                                (f"bash -c 'cd {folder} && {tail}'", newest),
                                (f'sh -c "cd {folder} && {tail}"', newest),
                                (f"bash <<'EOF'\ncd {folder} && {tail}\nEOF", newest),
                                (f"eval 'cd {folder} && {tail}'", newest)):
            out = self.render(self.chain(handover, [(command, output)]), env={'HOME': os.path.dirname(above)})
            self.assertNotIn('OTHER', out)

    def test_a_shell_with_many_flags_and_redirections_renders_at_once(self):
        handover = self.rendering('## user\nTask\n')
        # Each word after a shell or before a piped one reads one way,
        # so that the time to read them grows in step with their count,
        # not doubling with each more word, which would make it endless here
        command = ('bash' + ' -o 2>x' * 40 + ' -o >x' * 40 + ' -o &>x' * 40 + ' -o <x' * 40 + ' -o -x' * 40
                   + ' >x' + '<x>x&>x' * 40)
        piped = ("echo 'x' |" + '  sudo  -u  sudo' * 40 + ' sudo -u sudo' * 40 + ' sudo -Eu sudo' * 40
                 + ' sudo --user sudo' * 40
                 + ' sudo -uroot sudo' * 40 + ' sudo -u\\\n sudo' * 40 + ' sudo --user\\\n sudo' * 40
                 + ' sudo -u a\\b' * 40 + ' env FOO=a\\\n' * 40
                 + ' env -u env' * 40 + ' env FOO=1' * 40 + ' timeout -s' * 40 + ' y')
        self.run_on(self.chain(handover, [(command, 'Done\n'), (piped, 'Done\n')]), timeout=60)

    def test_a_long_run_of_words_that_a_shell_takes_renders_at_once(self):
        handover = self.rendering('## user\nTask\n')
        # A shell's name that is a redirection's file or a flag's value starts no command,
        # so that the time to read a run of such words grows in step with its length,
        # not with its square, which would make 8,000 of them take a minute,
        # and so does the time to look for a `cd` after each of a run of line breaks
        commands = ['sh' + ' -o sh' * 8000, 'bash' + ' --rcfile bash' * 8000, 'bash' + ' >  sh' * 8000,
                    'echo x' + ' < sh' * 8000, 'bash' + ' &> sh' * 8000, 'sh' + ' -o sh\\\n' * 8000,
                    'bash' + ' >  sh\\\n' * 8000, 'echo x' + '\n' * 80000 + 'echo y']
        self.run_on(self.chain(handover, [(command, 'Done\n') for command in commands]), timeout=10)

    def test_a_relative_read_after_a_cd_that_leaves_no_known_folder_shows_no_thinking(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nThe answer\n'
        handover = self.rendering(text)
        folder = self.folder.name
        # Then after a `)` that closes nothing, as a `case` pattern's, in a `$( )` that quotes hold,
        # after an apostrophe that pairs with no quote, escaped, in a heredoc or in a comment,
        # with a subshell, a `$( )` or a backtick's code after it, in double quotes too,
        # after a `)` and a `; cd` that quotes hold,
        # after a `cd` in a comment, one right after a subshell's `)` too, or in a heredoc,
        # after a `;cd` whose `;` a backslash escapes, after a `popd` or a `pushd` with no folder,
        # after a `cd` to `~-` or `~+`, and after a command whose name starts with `cd` or `popd`;
        # and then a relative read after a `cd` on a line that a backslash joins to the one before,
        # and a read by a glob after a `cd -`
        for command in (f'cd {folder} && (cd /tmp && ls) && cat r.md', f'cd {folder} && R=$(cd /tmp && pwd) && cat r.md',
                        f'cd {folder} && R=`ls; cd /tmp && pwd` && cat r.md',
                        f'cd {folder} && echo "`ls; cd /tmp && pwd`" && cat r.md',
                        f'cd {folder} && cd /tmp && cd - && cat r.md',
                        f'cd {folder} && case "$1" in x) ;; esac && (cd /tmp && ls) && cat r.md',
                        'cd /tmp && R="$(cd $D && cat r.md)" && echo "$R"',
                        f"cd {folder} && echo it\\'s && (cd /tmp && ls) && cat 'r.md'",
                        f"cd {folder} && cat > /tmp/x <<'EOF'\nDon't\nEOF\n(cd /tmp && ls) && cat 'r.md'",
                        f"cd {folder} && ls # don't\n(cd /tmp && ls) && cat 'r.md'",
                        f"cd {folder} && echo it\\'s && R=$(echo 'x' && cd /tmp && pwd) && cat r.md",
                        f"cd {folder} && echo it\\'s && (cd /tmp && echo 'x') && cat r.md",
                        f'cd {folder} && (git commit -qm "wip); cd later" && cd /tmp && ls) && cat r.md',
                        f'cd {folder} && git commit -qm "wip; cd later" && cat r.md',
                        f'cd {folder} && ls # done; cd /tmp\ncat r.md', f'cd {folder} && (ls)# ; cd /tmp\ncat r.md',
                        f"cd {folder} && cat > /tmp/x <<'EOF'\nthen; cd /tmp\nEOF\ncat r.md",
                        f'cd {folder} && echo \\;cd /tmp && cat r.md',
                        f'cd {folder} && pushd /tmp > /dev/null && popd > /dev/null && cat r.md',
                        f'cd {folder} && pushd /tmp > /dev/null\npushd\ncat r.md',
                        f'cd {folder} && pushd /tmp > /dev/null && pushd > /dev/null && cat r.md',
                        'cd /tmp && cd ~- && cat r.md', 'cd /tmp && cd ~+ && cat r.md',
                        f'cd {folder} && cdk deploy && cat r.md', f'cd {folder} && popdx && cat r.md',
                        f'cd {folder} && cd /tmp && true && \\\ncd - && cat r.md',
                        f'cd {folder} && cd /tmp && cd - && cat *.md'):
            self.assertNotIn('SECRET', self.render(self.chain(handover, [(command, unmarked(text))])))

    def test_a_parenthesis_that_quotes_hold_leaves_a_cd_after_it_known(self):
        handover = self.rendering('## user\nTask\n\n## assistant\nThe answer\n')
        os.remove(self.path('r.md'))
        # Another folder's file of the rendering's name, with no record,
        # would lose all its lines as a read of the gone rendering,
        # then after quotes in a `$( )`, after a `$(` that single quotes hold,
        # after a `; cd` and a `(` that quotes hold, on one line and on lines of their own,
        # after a `cd` to a folder that quotes hold, after a `#` that starts no word,
        # after a quote that quotes hold or that a backslash escapes, after a comment,
        # after a heredoc with tabs before its word and a comment on its line,
        # after one that a backslash quotes, after two on one line, after a here-string,
        # after a subshell in a `$( )` that quotes hold,
        # after a comment after a line break, a tab or a `(`, after a `#` right after a `$( )`,
        # after a heredoc with no `-` that holds its word after tabs,
        # after one with a quoted word and no apostrophe, after one with a space before its word,
        # after a line after a heredoc, after heredocs whose word holds a `-` or a `.`,
        # after a `#` right after a subshell's `)`, after quotes nested in a `${ }`,
        # after a `cd` that a backslash and a line break join to the line before as a word,
        # and after a `}` in double quotes, which closes no `${`
        for command in ('echo "(" && cd /repo && cat r.md', "grep -E '(a|b)' x; cd /repo && cat r.md",
                        'cd "$(dirname "$0")" && cd /repo && cat r.md', "echo '$(' && cd /repo && cat r.md",
                        'git commit -m "docs: say why; cd moves (see #12" && cd /repo && cat r.md',
                        'git commit -qm "fix: keep lines\n\ncd into the folder first (see #12" && cd /repo && cat r.md',
                        'cd "/repo" && cat r.md', 'echo x#y; cd /repo && cat r.md',
                        'echo "it\'s" && cd /repo && cat r.md', "echo it\\'s && cd /repo && cat r.md",
                        "# it's\ncd /repo && cat r.md", "cat <<-'EOF' # x\n\tit's\n\tEOF\ncd /repo && cat r.md",
                        "cat <<\\EOF\nit's\nEOF\ncd /repo && cat r.md",
                        "cat <<A - <<B\nit's\nA\nit's\nB\ncd /repo && cat r.md", 'cat <<< x\ncd /repo && cat r.md',
                        'R="$( (cd /tmp && ls) )"; cd /repo && cat r.md',
                        "ls\n# don't\ncd /repo && cat r.md", "ls\t# don't\ncd /repo && cat r.md",
                        "(# don't\nls)\ncd /repo && cat r.md", 'echo $(date)# ; cd /repo && cat r.md',
                        "cat <<'EOF'\n\tEOF\nit's\nEOF\ncd /repo && cat r.md",
                        "cat <<'EOF'\nplain\nEOF\ncd /repo && cat r.md",
                        "cat << 'EOF'\nit's\nEOF\ncd /repo && cat r.md",
                        "cat <<'EOF'\nx\nEOF\nls\ncd /repo && cat r.md",
                        "cat <<END-OF\nit's\nEND-OF\ncd /repo && cat r.md",
                        "cat <<'END.X'\nit's\nEND.X\ncd /repo && cat r.md",
                        "(true)#it's\ncd /repo && cat r.md", 'echo "${X:-"it\'s"}" && cd /repo && cat r.md',
                        'cd /repo && echo a \\\ncd - && cat r.md',
                        'echo "}" && cd /repo && cat r.md', 'awk "{print}" x; cd /repo && cat r.md'):
            out = self.render(self.chain(handover, [(command, 'Plan line one.\nPlan line two.\n')]))
            self.assertIn('[tool result] Plan line one.\nPlan line two.', out)

    def test_a_read_of_a_renderings_folder_by_a_cd_on_its_own_line_to_home_or_by_dots_shows_no_thinking(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nThe answer\n'
        handover = self.rendering(text)
        parent, name = os.path.split(self.folder.name)
        os.makedirs(self.path('sub'))
        cases = [(f'cd {self.folder.name}/sub\ncd ..\ncat r.md', parent), (f'cd ~/{name} && cat *.md', parent),
                 (f'cat ../{name}/*.md', parent), (f'cd /tmp && cd ~/{name} && cat r.md', parent)]
        # A bare `cd` before a separator, a line break or a comment enters HOME too, as `cd ~` does
        cases += [(command, self.folder.name) for command in (
            'cd /tmp && cd ~ && cat r.md', 'cd /tmp && cd && cat r.md', 'cd /tmp && cd; cat r.md',
            'cd /tmp && cd&&cat r.md', 'cd /tmp\ncd\ncat r.md', 'cd /tmp && cd # back home\ncat r.md',
            'cd /tmp && cd  # back home\ncat r.md', 'cd /tmp && cd\t# home\ncat r.md')]
        for command, home in cases:
            out = self.render(self.chain(handover, [(command, unmarked(text))]), env={'HOME': home})
            self.assertNotIn('SECRET', out)

    def test_a_read_of_a_renderings_folder_ends_a_passage_early_only_when_it_knows_the_passage(self):
        # The rendering on disk holds another one now than the one that the `cat` showed
        handover = self.rendering('## user\nTask\n\n## assistant\nThe answer\n')
        shown = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nThe answer\n'
        out = self.render(self.chain(handover, [(f'cat {self.folder.name}/*', shown)]))
        self.assertNotIn('SECRET', out)
        self.assertIn('The answer', out)

    def test_a_read_or_a_listing_of_a_rendering_from_before_it_changed_ends_no_passage_early(self):
        # The rendering, written after the call,
        # opens a passage with the `[thinking] ` line that the call showed
        handover = self.rendering('## user\nNew task\n\n## assistant\n[thinking] Let me look.\nNew thought\n\n'
                                  '## assistant\nNew answer\n')
        shown = '## user\nTask\n\n## assistant\n[thinking] Let me look.\nSECRET-B old\n\n## assistant\nDone\n'
        # The second lists the rendering's lines after its path,
        # as a `grep` of the folder above does, which names no folder of the renderings
        listing = ''.join(f"{self.path('r.md')}:{line}\n" for line in shown.split('\n')[:-1])
        for command, output in ((f'cat {self.folder.name}/*', shown),
                                (f'grep -r "" {os.path.dirname(self.folder.name)}/', listing),
                                ('./show-reviews', shown)):
            records = self.chain(handover, [(command, output)])
            records[1]['timestamp'] = '2020-01-01T00:00:00.000Z'
            out = self.render(records)
            self.assertNotIn('SECRET', out)
            self.assertIn('Done\n', out)

    def test_a_grep_that_lists_two_renderings_ends_a_passage_at_the_other_ones_lines(self):
        # The rendering of the passage is gone, so its passage runs to the next record that it lists
        handover = self.rendering('## user\nTask\n')
        with open(self.path('q.md'), 'w') as file:
            file.write('## user\nPlain answer on C319.\n')
        records = self.chain(f"{handover} The file {self.path('q.md')} is your previous live context.", [
            (f'grep -r C319 {self.folder.name}',
             f"{self.path('r.md')}:[thinking] SECRET-A C319\n{self.path('r.md')}:SECRET-B C319\n"
             f"{self.path('q.md')}:Plain answer on C319.\n")])
        os.remove(self.path('r.md'))
        out = self.render(records)
        self.assertNotIn('SECRET', out)
        self.assertIn('Plain answer on C319.', out)

    def test_a_glob_with_no_folder_or_a_file_after_a_cd_elsewhere_is_no_read_of_a_rendering(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nThe same line\n\n## assistant\nThe answer\n'
        handover = self.rendering(text)
        # The others as another folder's `r.md`, after a `cd` on a line of its own,
        # after a `cd` to a folder of HOME, and after a bare `cd`, which enters HOME,
        # before a separator, a line break or a comment,
        # the next two with a glob character after a `)` that no `/` follows, as code has,
        # the next ones with a variable in a command that reads no whole folder,
        # as one beside such a read or a `grep` that is not recursive,
        # then a read of a whole folder beside the rendering's, whose name starts its name,
        # and one under the rendering's, after a `cd` that a text follows,
        # one that gives the folder above it as an option's value after `=`,
        # one after a `cd` to that folder whose pattern is a glob with no folder before it,
        # one of `.` before a `cd` to it, an `rg` that gives no folder and reads a pipe or a `<`
        # after a `cd` to it, to the rendering's or to one not known,
        # a `find` of a folder after its `-L`,
        # a `grep` of a file whose pattern `-e` or `--regexp` gives, an `rg --files` of a folder,
        # one whose pattern cuts to `/` at its glob,
        # one before a `cd` to a folder not known, a `grep` whose pattern `-f` or `--file` gives,
        # one after a `cd` that a backtick in single quotes comes before,
        # an `rg` after a `|&` or a `|` that a blank and a line break follow,
        # code for another shell that enters a folder under that folder
        # or that a `cd` to it follows,
        # a script or a command whose name ends in `sh`, given flags or a heredoc,
        # a read of a file in code for another shell after a `cd` elsewhere,
        # and ones whose `$`, backtick or `)` no shell expands, as single quotes, a heredoc
        # or a commit message hold it, in a read of whole folders, of a file or of a glob,
        # or in code for another shell that quotes or a heredoc hold, its own heredoc too,
        # or that a script gets as its input, or that a backslash escapes in a heredoc whose word
        # quotes or a backslash hold, and code after a heredoc whose word tabs come before,
        # a read of a name that holds the quotes that a backslash escapes in a heredoc whose word
        # no quotes hold, code piped to a shell that runs a script, a process substitution's too,
        # after a redirection, a `<` too, or before a heredoc,
        # or to a command that names a shell or a script but runs neither,
        # as `grep bash`, `tee x.sh`, `sudo -iu root grep bash`, `sudo -tu root bash`
        # or `command -v bash`,
        # or after a `timeout` given no duration,
        # or with a line break, a `;`, a `&`, a `|` or a `)` after a word of the pipe's command,
        # as `| sudo` or `$(echo '<code>' | env -u HOME) bash`, which ends that command,
        # a shell's name on the line after a heredoc's `|`,
        # where the heredoc's body starts, a heredoc, a here-string or a `-c`
        # on the line after a shell's name or its flag's value, code on the line after a `-c`,
        # a `<<<`, `eval`, `echo` or `echo`'s flags,
        # a backslash and a line break with no blank beside them,
        # which make the words on their two lines one word, as `sudo\` with `bash` on the next line,
        # a redirection's file or a `<(` on the line after its operator, which no shell takes,
        # a second `--` after `command` or `nohup`, which each runs as a command,
        # a `-c` or a here-string after a redirection of a file named `bash` or `sh`,
        # with a blank between them too,
        # and a read of a name that holds the `$` that a double backslash leaves escaped,
        # in double quotes or in a heredoc whose word no quotes hold
        for command in (f'cat *.txt > {self.path("out.txt")}', f'cd {self.folder.name}\ncd /tmp\ncat r.md',
                        'cd ~/notes && cat r.md', f'cd {self.folder.name} && cd && cat r.md',
                        f'cd {self.folder.name} && cd; cat r.md', f'cd {self.folder.name}\ncd\ncat r.md',
                        f'cd {self.folder.name} && cd # back home\ncat r.md',
                        'cd /tmp && python3 -c "print(open(\'notes.txt\').read().split()[0])"',
                        "cd /tmp && grep -E '^(fix|feat)?: ' log.txt", 'grep -rh same notes; echo "$X"',
                        'grep -rh same notes\necho "$X"', 'echo "$X" | grep -rh same notes',
                        'grep -rh same notes && echo "$X"', 'grep -h same "$X"',
                        f'grep -rh same {self.folder.name[:-1]}',
                        f'echo {"a" * 40}; cd {self.path("notes")} && grep -rh same .',
                        f'grep -rh same notes --exclude-dir={os.path.dirname(self.folder.name)}',
                        f"cd {os.path.dirname(self.folder.name)} && grep -rh '[a-z]' notes",
                        f'grep -rh same .; cd {os.path.dirname(self.folder.name)}',
                        f'cd {os.path.dirname(self.folder.name)} && cat notes.txt | rg same',
                        f'cd {os.path.dirname(self.folder.name)} && git log --format=%s |\n  rg -N same',
                        f'cd {os.path.dirname(self.folder.name)} && rg same < notes.txt',
                        f'cd {self.folder.name} && cat notes.txt | rg same', 'cd "$X" && git log | rg same',
                        f'cd {os.path.dirname(self.folder.name)} && find -L notes -name x -exec cat {{}} +',
                        f'cd {os.path.dirname(self.folder.name)} && grep -rh -e same notes.txt',
                        f'cd {os.path.dirname(self.folder.name)} && grep -rh --regexp=same notes',
                        f'cd {os.path.dirname(self.folder.name)} && rg --files notes',
                        "grep -rh '//.*same' notes",
                        'grep -rh same notes && cd "$X"',
                        f'cd {os.path.dirname(self.folder.name)} && grep -rh -f pats notes',
                        f'cd {os.path.dirname(self.folder.name)} && grep -rh --file=pats notes',
                        "echo 'a`b'; cd /usr && grep -rh same .",
                        f'cd {os.path.dirname(self.folder.name)} && cat notes.txt |& rg same',
                        f'cd {os.path.dirname(self.folder.name)} && cat notes.txt | \n  rg same',
                        f"cd {os.path.dirname(self.folder.name)} && bash -c 'cd notes && grep -rh same .'",
                        f"bash -c 'grep -rh same .'; cd {os.path.dirname(self.folder.name)}",
                        "./run.sh -c 'grep -rh same $R'", "./run.sh <<'EOF'\ngrep -rh same $R\nEOF",
                        "crush -c 'grep -rh same $R'", "./my-sh -c 'grep -rh same $R'",
                        "./my-sh <<'EOF'\ngrep -rh same $R\nEOF", "cd /usr && bash -c 'cat r.md'",
                        "grep -rn '`x`' notes", "rg -n '`format-findings`' home", "grep -rn '$(' notes",
                        "grep -rn '$HOME/x' notes", "cat <<'EOF'\nrun find . -name x and `cat` it\nEOF",
                        "grep -n '$R/r.md' notes", "grep -n '$R/*.md' notes", "grep -n '`pwd`/r.md' notes",
                        "grep -n '$(pwd)/r.md' notes", "grep -n '$(pwd)/*.md' notes",
                        "cat <<'EOF'\nsee $R/r.md\nEOF", "git commit -m 'read $R/r.md'",
                        "cat <<'EOF'\nbash -c 'grep -rh same $R'\nEOF",
                        f"cat <<'EOF'\nbash -c 'grep -rh same {os.path.dirname(self.folder.name)}'\nEOF",
                        "cat > run.sh <<'EOF'\nsh -c \"grep -rn same $R\"\nEOF",
                        "echo 'sh -c \"grep -rh same $R\"'", "echo 'bash -c \"cat $R/r.md\"'",
                        "cat <<'EOF'\nbash <<'X'\ngrep -rh same $R\nX\nEOF",
                        "echo 'cat $R/r.md' | ./run.sh", "echo 'cat $R/r.md' | bash run.sh",
                        "cat <<'EOF' | ./run.sh\ncat $R/r.md\nEOF", "bash <<'EOF'\ncat \\$R/r.md\nEOF",
                        "bash <<\\EOF\ncat \\$R/r.md\nEOF",
                        f"cd /usr && bash <<-'EOF'\n\tcd {os.path.dirname(self.folder.name)}\n\tEOF\ngrep -rh same .",
                        f'bash <<EOF\ngrep -rh same \\"{os.path.dirname(self.folder.name)}\\"\nEOF',
                        "cat <<'EOF' | bash run.sh\ncat $R/r.md\nEOF", "echo 'cat $R/r.md' | bash &>/dev/null run.sh",
                        "echo 'cat $R/r.md' | grep bash", "echo 'cat $R/r.md' | tee x.sh",
                        "echo x >bash -c 'cat $R/r.md'", "echo x <bash -c 'cat $R/r.md'",
                        "echo 'cat $R/r.md' | sudo grep bash", "echo 'cat $R/r.md' | env grep bash",
                        "echo 'cat $R/r.md' | timeout 5 grep bash", "echo 'cat $R/r.md' | tee bash",
                        "echo 'cat $R/r.md' | timeout bash", "echo x > bash -c 'cat $R/r.md'",
                        "echo x 2> bash -c 'cat $R/r.md'", "echo x < bash -c 'cat $R/r.md'",
                        "echo x &> bash -c 'cat $R/r.md'", "echo x > sh <<< 'cat $R/r.md'",
                        "echo 'cat $R/r.md' | sudo\nbash", "echo 'cat $R/r.md' | env\nbash",
                        "echo 'cat $R/r.md' | timeout\n5 bash", "cat <<'EOF' | sudo\nbash\ncat $R/r.md\nEOF",
                        "echo 'cat $R/r.md' | 2>/dev/null\nbash", "echo 'cat $R/r.md' | sudo -u\nroot bash",
                        "echo 'cat $R/r.md' | sudo -u x;y bash", "echo 'cat $R/r.md' | FOO=1;x bash",
                        "echo 'cat $R/r.md' | sudo -E;x bash", "echo 'cat $R/r.md' | sudo -E;u x bash",
                        "echo 'cat $R/r.md' | sudo -iu root grep bash", "echo 'cat $R/r.md' | sudo -tu root grep bash",
                        "echo 'cat $R/r.md' | command -v bash", "bash\n>x <<'EOF'\ncat $R/r.md\nEOF",
                        "echo 'cat $R/r.md' | sudo\n-E bash", "bash\n<<'EOF'\ncat $R/r.md\nEOF",
                        "bash\n<<< 'cat $R/r.md'", "bash\n-c 'cat $R/r.md'", "bash -o pipefail\n-c 'cat $R/r.md'",
                        "bash -c\n'cat $R/r.md'", "eval\n'cat $R/r.md'", "echo\n'cat $R/r.md' | bash",
                        "bash <<<\n'cat $R/r.md'", "echo -n\n'cat $R/r.md' | bash",
                        "cat <<'EOF' |\nbash\ncat $R/r.md\nEOF", "cat <<'EOF' |\n\nbash\ncat $R/r.md\nEOF",
                        "cat <<'EOF' |\nsudo bash\ncat $R/r.md\nEOF", "echo 'cat $R/r.md' | sudo -u $(id -un) y bash",
                        "echo 'cat $R/r.md' | sudo 2>&1 grep bash", "echo 'cat $R/r.md' | sudo -tu root bash",
                        "echo 'cat $R/r.md' | env -ua x bash", "X=$(echo 'cat $R/r.md' | env -u HOME) bash",
                        "echo 'cat $R/r.md' | sudo\\\nbash", "echo 'cat $R/r.md' | env\\\nbash",
                        "echo 'cat $R/r.md' | nohup\\\nbash", "echo 'cat $R/r.md' | timeout\\\n5 bash",
                        "echo 'cat $R/r.md' | sudo -E\\\nbash", "bash\\\n-c 'cat $R/r.md'",
                        "bash -c\\\n'cat $R/r.md'", "eval\\\n'cat $R/r.md'", "echo\\\n'cat $R/r.md' | bash",
                        "echo 'cat $R/r.md' | bash >\nout.txt", "echo 'cat $R/r.md' | sudo -u root&& bash",
                        "echo 'cat $R/r.md' | env FOO=a|b bash", "echo 'cat $R/r.md' | command -- grep bash",
                        "echo 'cat $R/r.md' | nohup -- grep bash", "echo 'cat $R/r.md' | bash\\\n-s",
                        "bash --rcfile\\\nx -c 'cat $R/r.md'", "echo 'cat $R/r.md' | sudo\\\n-E bash",
                        "echo 'cat $R/r.md' | sudo --user\\\nroot bash", "echo 'cat $R/r.md' | command\\\n-p bash",
                        "echo -n\\\n'cat $R/r.md' | bash", "echo 'cat $R/r.md' | nohup\\\n-- bash",
                        "echo 'cat $R/r.md' | command\\\n-- bash", "echo 'cat $R/r.md' | bash <\n<(echo x)",
                        "echo 'cat $R/r.md' | command -- -- bash", "echo 'cat $R/r.md' | nohup -- -- bash",
                        "echo 'cat $R/r.md' | bash <(echo x)", "echo 'cat $R/r.md' | bash < x run.sh",
                        "echo 'cat $R/r.md' | bash run.sh <<'EOF'\necho x\nEOF",
                        'bash -c "cat \\\\\\$R/r.md"', 'bash <<EOF\ncat \\\\\\$R/r.md\nEOF'):
            out = self.render(self.chain(handover, [(command, 'The same line\n')]), env={'HOME': self.path('home')})
            self.assertIn('[tool result] The same line', out)
        # And so does another tool's call that quotes such a read or path, which no shell runs
        for name, value in (('Agent', {'prompt': 'Check what `grep -r x notes` prints and report each line.'}),
                            ('SendMessage', {'message': 'Run `find notes -name x` and tell me.'}),
                            ('Agent', {'prompt': 'Run `cat $R/r.md` and report each line.'}),
                            ('SendMessage', {'message': 'Read $R/*.md and tell me.'})):
            records = [user('u0', None, handover),
                       assistant('c0', 'u0', [{'type': 'tool_use', 'id': 't0', 'name': name, 'input': value}]),
                       result('r0', 'c0', 't0', 'The same line\n')]
            self.assertIn('[tool result] The same line', self.render(records))

    def test_a_numbered_listing_of_a_gone_renderings_folder_by_heading_shows_no_thinking(self):
        handover = self.rendering('## user\nFix C319 now.\n\n## assistant\nDone\n')
        os.remove(self.path('r.md'))
        # The listing shows a record first, as a gone rendering's lines before one are lost anyway
        out = self.render(self.chain(handover, [(
            f"rg --heading -n -e '## user' -e C319 {self.folder.name}", f"{self.path('r.md')}\n1:## user\n"
            '2:Fix C319 now.\n5:[thinking] SECRET-A I should look at C319.\n7:SECRET-B the fix needs C319.\n')]))
        self.assertNotIn('SECRET', out)
        self.assertIn('2:Fix C319 now.', out)

    def test_a_listing_of_a_gone_rendering_loses_its_lines_before_a_record_as_a_read_of_it_does(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'Run the tests.\nSECRET-B the fix needs C319.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        os.remove(self.path('r.md'))
        # Each lists a line inside a passage, which no read showed
        for command, listing in (('rg --heading -n needs', 'r.md\n7:SECRET-B the fix needs C319.\n'),
                                 ('rg -n needs', 'r.md:7:SECRET-B the fix needs C319.\n')):
            out = self.render(self.chain(handover, [(f'cd {self.folder.name} && {command}', listing)]))
            self.assertNotIn('SECRET', out)
        # The session's numbered reads show every line of the rendering before the lines listed
        head = '\n'.join(f'{1 + i:6}\t{line}' for i, line in enumerate(text.split('\n')[:9]))
        for command, listing, kept in (
                ('rg -n C319', 'r.md:2:Fix C319 now.\nr.md:7:SECRET-B the fix needs C319.\nr.md:10:Done with C319.\n',
                 'r.md:2:Fix C319 now.\nr.md:10:Done with C319.'),
                ('rg --heading -n C319', 'r.md\n2:Fix C319 now.\n7:SECRET-B the fix needs C319.\n10:Done with C319.\n',
                 'r.md\n2:Fix C319 now.\n10:Done with C319.')):
            out = self.render(self.chain(handover, [
                ({'file_path': self.path('r.md'), 'offset': 1, 'limit': 9}, head),
                (f'cd {self.folder.name} && {command}', listing)]))
            self.assertNotIn('SECRET', out)
            self.assertIn(kept, out)

    def test_a_listing_by_a_name_of_two_renderings_loses_the_lines_of_the_gone_one_alone(self):
        gone = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'Run the tests.\nSECRET-B the fix needs C319.\n\n## assistant\nDone with C319.\n')
        kept = '## user\nTask two\n\n## assistant\nPlain two.\nline six\n}\nC319.\nline nine\n'
        for one, text in (('s1', gone), ('s2', kept)):
            os.makedirs(self.path(one))
            with open(self.path(f'{one}/r.md'), 'w') as file:
                file.write(text)
        handover = ' '.join(f"The file {self.path(f'{one}/r.md')} is your previous live context."
                            for one in ('s1', 's2'))
        os.remove(self.path('s1/r.md'))
        # The one on disk holds no thinking,
        # and then the session's numbered reads show its lines before the line listed
        head = '\n'.join(f'{1 + i:6}\t{line}' for i, line in enumerate(kept.split('\n')[:9]))
        for steps in ([], [({'file_path': self.path('s2/r.md'), 'offset': 1, 'limit': 9}, head)]):
            out = self.render(self.chain(handover, steps + [('rg -n needs', 'r.md:7:SECRET-B the fix needs C319.\n')]))
            self.assertNotIn('SECRET', out)
        # And so does one that starts in a folder that is not known before its `cd`,
        # though the file in the folder that its `cd` enters holds its lines,
        # and one that runs in another folder than its `cd` enters,
        # as the file there lacks its line, numbered or not, holds it at another number,
        # has a blank line there or a short line that the listed line holds, as `}` or `C319.`,
        # or holds another of its lines alone
        s1, s2, secret = self.path('s1'), self.path('s2'), 'r.md:7:SECRET-B the fix needs C319.'
        two, plan = 'r.md:2:Task two\nr.md:5:Plain two.', 'r.md:1:Plan line one.\nr.md:2:Plan line two.'
        for command, listing in ((f'rg -n two; cd {s2}', two),
                                 (f"cd {s2} && bash -c 'cd {s1} && grep -Hn needs r.md'", secret),
                                 (f'cd {s2} && sh -c "cd {s1}; grep -Hn needs r.md"', secret),
                                 (f"cd {s2} && bash -c 'cd {s1} && grep -H needs r.md'",
                                  'r.md:SECRET-B the fix needs C319.'),
                                 (f'cd {s2} && env -C {s1} grep -Hn needs r.md', secret),
                                 (f'cd {s2} && git -C {s1} grep -n needs', secret),
                                 (f"cd {s2} && bash <<'EOF'\ncd {s1}\ngrep -Hn needs r.md\nEOF", secret),
                                 (f"cd {s2} && bash -c 'cd {s1} && grep -Hn two r.md'", 'r.md:7:Plain two.'),
                                 (f"cd {s2} && bash -c 'cd {s1} && grep -Hn needs r.md'", 'r.md:3:SECRET-B needs'),
                                 (f"cd {s2} && bash -c 'cd {s1} && grep -Hn needs r.md'",
                                  'r.md:7:SECRET-B the fix needs ${x}'),
                                 (f"cd {s2} && bash -c 'cd {s1} && grep -Hn needs r.md'",
                                  'r.md:8:SECRET-B the fix needs C319.'),
                                 (f"cd {s2} && bash -c 'cd {s1} && grep -Hn -e \"^$\" -e needs r.md'",
                                  'r.md:3:\n' + secret)):
            self.assertNotIn(listing, self.render(self.chain(handover, [(command, listing + '\n')])))
        # A listing after a `cd` or a `pushd` to the one on disk, or to another folder's file,
        # as a bare `cd` right before a `;` or a `&&` enters HOME's,
        # keeps its lines, as do ones of parts of the lines, numbered or not,
        # one with their columns, one with no numbers and one of their count
        os.makedirs(self.path('E'))
        with open(self.path('E/r.md'), 'w') as file:
            file.write('Plan line one.\nPlan line two.\n')
        e = self.path('E')
        for command, listing in ((f'cd {s2} && grep -Hn two r.md', two), (f'pushd {s2} && grep -Hn two r.md', two),
                                 (f'cd {e} && grep -Hn Plan r.md', plan),
                                 (f'cd {e} && grep -Hno Plan r.md', 'r.md:1:Plan\nr.md:2:Plan'),
                                 (f'cd {e} && rg --vimgrep Plan r.md',
                                  'r.md:1:1:Plan line one.\nr.md:2:1:Plan line two.'),
                                 (f'cd {s2} && grep -H two r.md', 'r.md:Task two\nr.md:Plain two.'),
                                 (f'cd {s2} && grep -Ho two r.md', 'r.md:two\nr.md:two'),
                                 (f'cd {s2} && grep -H two r.md | cut -c1-8', 'r.md:Tas\nr.md:Pla'),
                                 (f'cd {s2} && grep -Hc two r.md', 'r.md:2'), ('cd; grep -Hn Plan r.md', plan),
                                 ('cd&&grep -Hn Plan r.md', plan)):
            out = self.render(self.chain(handover, [(command, listing + '\n')]), env={'HOME': e})
            self.assertIn('[tool result] ' + listing, out)

    def test_a_listing_by_heading_matches_its_lines_unnumbered_up_to_a_blank_line(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'SECRET-B the fix needs C319.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        # A numbered listing that starts inside a passage, and so shows no `[thinking] ` line
        out = self.render(self.chain(handover, [(
            f'cd {self.folder.name} && rg --heading -n "fix needs"', 'r.md\n6:SECRET-B the fix needs C319.\n')]))
        self.assertNotIn('SECRET', out)
        # Another file's lines after the blank line are none of a gone rendering's passage
        records = self.chain(handover, [(
            f'cd {self.folder.name} && rg --heading -n C319',
            'r.md\n5:[thinking] SECRET-A C319\n6:SECRET-B C319\n\nnotes.txt\n3:Plain C319 line.\n')])
        os.remove(self.path('r.md'))
        out = self.render(records)
        self.assertNotIn('SECRET', out)
        self.assertIn('3:Plain C319 line.', out)

    def test_an_unnumbered_listing_by_heading_runs_over_blank_lines_up_to_the_next_heading(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\nRun the tests.\n'
                'SECRET-B the fix needs C319.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        notes = 'zz-notes.txt\nNote: C319 is fixed.\n'
        # rg shows a blank line of the rendering as the blank line it puts between files
        for flags in ('-C2', '-v zzz'):
            out = self.render(self.chain(handover, [
                (f'cd {self.folder.name} && rg --heading {flags} C319', f'r.md\n{unmarked(text)}\n{notes}')]))
            self.assertNotIn('SECRET', out)
            self.assertIn('Done with C319.\n\n' + notes.strip(), out)

    def test_an_unnumbered_listing_by_heading_matches_its_lines_as_it_shows_them(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\n3:SECRET-B run the tests.\n\n## assistant\nDone\n'
        handover = self.rendering(text)
        # The line of the passage reads as numbered,
        # and the `n` of the second call's `-tmarkdown` is the type's, which numbers no line
        for flags in ('', ' -tmarkdown'):
            out = self.render(self.chain(handover, [(f'cd {self.folder.name} && rg --heading{flags} "run the tests"',
                                                     'r.md\n3:SECRET-B run the tests.\n')]))
            self.assertNotIn('SECRET', out)

    def test_a_flag_that_takes_the_rest_of_its_cluster_as_its_value_reads_as_no_other_flag(self):
        text = ('## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\n3:SECRET-B run the tests.\nRun the tests.\n'
                '\n## assistant\nDone\n')
        handover = self.rendering(text)
        folder = self.folder.name
        # As in `-tpy`, the `n` or `p` after each such letter is its value,
        # which neither numbers lines nor puts them under headings
        for letter in 'ABCEMTdefgjmrt':
            out = self.render(self.chain(handover, [
                (f'cd {folder} && rg --heading -{letter}n "run the tests"', 'r.md\n3:SECRET-B run the tests.\n'),
                (f'cd {folder} && rg -{letter}p tests notes.txt', 'r.md\nRun the tests.\n')]))
            self.assertNotIn('SECRET', out)
            self.assertIn('[tool result] r.md\nRun the tests.', out)

    def test_a_read_of_a_renderings_folder_by_its_real_path_or_with_the_rendering_shows_no_thinking(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\nRun the tests.\n'
                'SECRET-B the fix needs C319.\n\n## assistant\nDone with C319.\n')
        self.rendering(text)
        link = self.folder.name + '-link'
        os.symlink(self.folder.name, link)
        self.addCleanup(os.remove, link)
        # The handover names the rendering through a link
        out = self.render(self.chain(f'The file {link}/r.md is your previous live context.', [
            (f'grep -rh needs {self.folder.name}', 'SECRET-B the fix needs C319.\n')]))
        self.assertNotIn('SECRET', out)
        # A call that names the rendering is a read of it,
        # which loses a gone one's lines before a record
        records = self.chain(self.rendering(text), [
            (f"ls {self.folder.name} && sed -n '6,7p' {self.path('r.md')}", 'r.md\nRun the tests.\nSECRET-B\n')])
        os.remove(self.path('r.md'))
        self.assertNotIn('SECRET', self.render(records))

    def test_lines_after_a_gap_that_open_with_a_record_line_are_no_lines_outside_thinking(self):
        # Line 7 quotes a record line inside the passage, after a line that no read shows
        text = ('## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B quotes:\n## assistant\n'
                'SECRET-C\n\n## assistant\nThe answer\n')
        handover = self.rendering(text)
        lines = text.split('\n')

        def read(tool_id, parent, offset, limit):
            numbered = '\n'.join(f'{offset + i:6}\t{line}' for i, line in enumerate(lines[offset - 1:offset - 1 + limit]))
            return [assistant(f'c{tool_id}', parent, [{'type': 'tool_use', 'id': tool_id, 'name': 'Read', 'input': {
                        'file_path': self.path('r.md'), 'offset': offset, 'limit': limit}}]),
                    result(f'r{tool_id}', f'c{tool_id}', tool_id, numbered)]
        records = [user('u1', None, handover)]
        records += read('t1', 'u1', 1, 5)
        records += read('t2', 'rt1', 7, 5)
        records += [call('c3', 'rt2', 't3', f"sed -n '8p' {self.path('r.md')}"), result('r3', 'c3', 't3', 'SECRET-C\n')]
        self.assertNotIn('SECRET-C', self.render(records))

    def test_a_relative_read_counts_for_the_rendering_of_its_name_that_is_on_disk(self):
        old, new = os.path.join(self.folder.name, 's1', 'r.md'), os.path.join(self.folder.name, 's2', 'r.md')
        os.makedirs(os.path.dirname(new))
        # The newer rendering quotes the line that handed over the older one, which is gone
        text = (f'## user\nThe file {old} is your previous live context.\n\n'
                '## assistant\nalpha line\nbeta line\ngamma line\n')
        with open(new, 'w') as file:
            file.write(text)
        lines = text.split('\n')
        head = '\n'.join(f'{1 + i:6}\t{line}' for i, line in enumerate(lines[:4]))
        records = [user('u1', None, f'The file {new} is your previous live context.'),
                   assistant('c1', 'u1', [{'type': 'tool_use', 'id': 't1', 'name': 'Read',
                                           'input': {'file_path': new, 'offset': 1, 'limit': 4}}]),
                   result('r1', 'c1', 't1', head),
                   call('c2', 'r1', 't2', f'cd {os.path.dirname(new)} && tail -n +5 r.md'),
                   result('r2', 'c2', 't2', '\n'.join(lines[4:]))]
        # The renderings come in the order of their hashes, which change from run to run
        for seed in range(8):
            out = self.render(records, env={'PYTHONHASHSEED': str(seed)})
            self.assertIn('alpha line\nbeta line\ngamma line', out)

    def test_a_relative_read_after_a_cd_counts_for_the_rendering_in_that_folder_even_when_gone(self):
        handover = ' '.join(f"The file {self.path(f'{one}/r.md')} is your previous live context." for one in ('s1', 's2'))
        lines = ['## user', 'Task one', '', '## assistant',
                 '[thinking] SECRET-X starts', 'SECRET-Y goes on', 'SECRET-Z ends', '', '## assistant', 'Done']
        # Each of the two renderings is gone in turn, the other on disk holding no thinking,
        # as in one of the two turns the order of their hashes puts the one on disk first
        for gone, kept in (('s1', 's2'), ('s2', 's1')):
            os.makedirs(self.path(kept), exist_ok=True)
            with open(self.path(f'{kept}/r.md'), 'w') as file:
                file.write('## user\nTask two\n\n## assistant\nPlain two.\n')
            # The second slice's `cd` comes in its own call, then in an earlier one
            for cd in (f'cd {self.path(gone)} && ', ''):
                out = self.render(self.chain(handover, [
                    (f"cd {self.path(gone)} && sed -n '1,4p' r.md", '\n'.join(lines[:4]) + '\n'),
                    (f"{cd}sed -n '6,7p' r.md", '\n'.join(lines[5:7]) + '\n')]), env={'PYTHONHASHSEED': '0'})
                self.assertNotIn('SECRET', out)
            os.remove(self.path(f'{kept}/r.md'))

    def test_a_relative_read_of_one_of_two_renderings_of_a_name_on_disk_shows_no_thinking(self):
        old_text = '## user\nhi\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B goes on\nSECRET-C goes on\n\n## user\nok\n'
        # Either one may sort first
        for old_folder, new_folder in (('z1', 'a2'), ('a1', 'z2')):
            old, new = self.path(f'{old_folder}/r.md'), self.path(f'{new_folder}/r.md')
            # The newer rendering quotes the line that handed over the older one
            new_text = f'## user\nThe file {old} is your previous live context.\n\n## assistant\nfine answer\nmore\n'
            for path, text in ((old, old_text), (new, new_text)):
                os.makedirs(os.path.dirname(path))
                with open(path, 'w') as file:
                    file.write(text)
            head = '\n'.join(f'{1 + i:6}\t{line}' for i, line in enumerate(new_text.split('\n')[:5]))
            read = ({'file_path': new, 'offset': 1, 'limit': 5}, head)
            slice_ = ("sed -n '6,7p' r.md", 'SECRET-B goes on\nSECRET-C goes on\n')
            # The second names both renderings, as its `cd` comes in an earlier call
            for steps in ([read, (f'cd {os.path.dirname(old)} && {slice_[0]}', slice_[1])],
                          [read, (f'cd {os.path.dirname(old)}', ''), slice_]):
                records = self.chain(f'The file {new} is your previous live context.', steps)
                for seed in range(4):
                    self.assertNotIn('SECRET', self.render(records, env={'PYTHONHASHSEED': str(seed)}))

    def test_a_read_by_a_quoted_folder_or_by_the_real_folder_of_a_link_shows_no_thinking(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nThe answer\n'
        handover = self.rendering(text)
        link = self.folder.name + '-link'
        os.symlink(self.folder.name, link)
        self.addCleanup(os.remove, link)
        # The last names the folder that the handover's link leads to, by a relative path,
        # as after a `cd` to the folder above in an earlier call
        for handover, command, output in (
                (handover, f'grep -h -A1 starts "{self.folder.name}"/*.md', '[thinking] SECRET-A starts\nSECRET-B\n'),
                (handover, f"cat '{self.folder.name}'/r.md", text),
                (f'The file {link}/r.md is your previous live context.', f'cat {os.path.basename(self.folder.name)}/r.md',
                 text)):
            self.assertNotIn('SECRET', self.render(self.chain(handover, [(command, unmarked(output))])))

    def test_a_line_of_a_rendering_that_reads_like_a_mark_of_a_gap_is_no_gap(self):
        text = ('## user\nTask\na gap\nfi\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\nfi\n\n'
                '## assistant\nEnd\n')
        handover = self.rendering(text)
        out = self.render([
            user('u1', None, handover),
            call('c1', 'u1', 't1', f"cat {self.path('r.md')}"),
            result('r1', 'c1', 't1', unmarked(text)),
        ])
        self.assertNotIn('SECRET', out)
        self.assertIn('a gap\nfi', out)

    def test_a_record_after_a_gap_in_a_passage_ends_what_it_shows_of_the_passage(self):
        text = ('## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\nSECRET-C\n\n'
                '## assistant\nDone with C319.\nNext\n\n## user\nGo\n')
        handover = self.rendering(text)
        lines = text.split('\n')

        def read(tool_id, parent, offset, limit):
            numbered = '\n'.join(f'{offset + i:6}\t{line}' for i, line in enumerate(lines[offset - 1:offset - 1 + limit]))
            return [assistant(f'c{tool_id}', parent, [{'type': 'tool_use', 'id': tool_id, 'name': 'Read', 'input': {
                        'file_path': self.path('r.md'), 'offset': offset, 'limit': limit}}]),
                    result(f'r{tool_id}', f'c{tool_id}', tool_id, numbered)]
        # Lines 1 to 6 leave a passage open, and lines 9 to 13 start at a record
        records = [user('u1', None, handover)]
        records += read('t1', 'u1', 1, 6)
        records += read('t2', 'rt1', 9, 5)
        records += [call('c3', 'rt2', 't3', f"tail -n +6 {self.path('r.md')}"),
                    result('r3', 'c3', 't3', '\n'.join(lines[5:]))]
        os.remove(self.path('r.md'))
        out = self.render(records)
        self.assertNotIn('SECRET', out)
        self.assertIn('    10\tDone with C319.', out)
        self.assertIn('## assistant\nDone with C319.', out)

    def test_slices_with_gaps_or_shifted_by_a_lost_blank_line_show_no_thinking(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\nSECRET-C\nSECRET-D\n\n## assistant\nEnd\n'
        handover = self.rendering(text)
        lines = text.split('\n')

        def read(tool_id, parent, offset, limit):
            numbered = '\n'.join(f'{offset + i:6}\t{line}' for i, line in enumerate(lines[offset - 1:offset - 1 + limit]))
            return [assistant(f'c{tool_id}', parent, [{'type': 'tool_use', 'id': tool_id, 'name': 'Read', 'input': {
                        'file_path': self.path('r.md'), 'offset': offset, 'limit': limit}}]),
                    result(f'r{tool_id}', f'c{tool_id}', tool_id, numbered)]
        # The slice of lines 3 to 7 loses its blank line 3, so its lines are no lines 3 to 6
        records = [user('u1', None, handover),
                   call('c1', 'u1', 't1', f"sed -n '3,7p' {self.path('r.md')}"),
                   result('r1', 'c1', 't1', '\n'.join(lines[3:7]) + '\n')]
        records += read('t2', 'r1', 1, 4)
        records += read('t3', 'rt2', 7, 2)
        self.assertNotIn('SECRET', self.render(records))
        os.remove(self.path('r.md'))
        self.assertNotIn('SECRET', self.render(records))

    def test_a_read_of_an_emptied_rendering_shows_no_thinking(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\nSECRET-C\n\n## assistant\nEnd\n'
        handover = self.rendering(text)
        out_lines = text.split('\n')
        records = [user('u1', None, handover),
                   call('c1', 'u1', 't1', f"tail -n +6 {self.path('r.md')} | head -n 3"),
                   result('r1', 'c1', 't1', '\n'.join(out_lines[5:8]))]
        open(self.path('r.md'), 'w').close()
        self.assertNotIn('SECRET', self.render(records))

    def test_a_slice_that_starts_at_a_thought_of_a_rendering_written_over_shows_none_of_it(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nEnd\n'
        handover = self.rendering(text)
        out_lines = text.split('\n')
        records = [user('u1', None, handover),
                   call('c1', 'u1', 't1', f"tail -n +5 {self.path('r.md')} | head -n 2"),
                   result('r1', 'c1', 't1', '\n'.join(out_lines[4:6]))]
        self.rendering('## user\nAnother task\n\n## assistant\n[thinking] Other thoughts\n')
        self.assertNotIn('SECRET', self.render(records))

    def test_a_slice_from_inside_a_passage_of_a_rendering_changed_since_the_read_shows_none_of_it(self):
        text = ('## user\nFix C319 now.\n\n## assistant\n[thinking] SECRET-A I should look at C319.\n'
                'SECRET-B the fix needs C319.\nSECRET-C and C319 needs a test.\n\n## assistant\nDone with C319.\n')
        handover = self.rendering(text)
        self.rendering('## user\nAnother task\n\n## assistant\nDone.\n')
        lines = text.split('\n')
        numbered = ''.join(f'{n:6}\t{lines[n - 1]}\n' for n in range(6, 11))
        listed = ['SECRET-B the fix needs C319.', 'SECRET-C and C319 needs a test.']
        # Each starts inside the passage, as a Read from its second line, a `tail`
        # or a listing does, and the file holds another rendering by the time the script runs
        for command, output, kept in (
                ({'file_path': self.path('r.md'), 'offset': 6}, numbered, '    10\tDone with C319.'),
                (f"tail -n +6 {self.path('r.md')}", '\n'.join(lines[5:]), '## assistant\nDone with C319.'),
                (f'cd {self.folder.name} && rg -n needs',
                 ''.join(f'r.md:{6 + i}:{line}\n' for i, line in enumerate(listed)), None),
                (f'cd {self.folder.name} && rg --heading -n needs',
                 'r.md\n' + ''.join(f'{6 + i}:{line}\n' for i, line in enumerate(listed)), None)):
            records = self.chain(handover, [(command, output)])
            for one in records:
                one['timestamp'] = '2020-01-01T00:00:00.000Z'
            out = self.render(records)
            self.assertNotIn('SECRET', out)
            if kept:
                self.assertIn(kept, out)

    def test_a_read_that_names_two_renderings_takes_the_one_changed_since_the_read(self):
        old_text = ('## user\nhi\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B goes on\nSECRET-C goes on\n\n'
                    '## user\nok\n')
        # The one changed since the read sorts last by its path
        current, changed = self.path('a1/r.md'), self.path('z2/r.md')
        for path, text in ((current, '## user\nTask\n\n## assistant\nThe answer\n'), (changed, old_text)):
            os.makedirs(os.path.dirname(path))
            with open(path, 'w') as file:
                file.write(text)
        os.utime(current, (0, 0))
        handover = (f'The file {current} is your previous live context.\n'
                    f'The file {changed} is your previous live context.')
        # The second names both renderings, as its `cd` comes in an earlier call
        records = self.chain(handover, [(f"cd {self.path('z2')}", ''),
                                        ("sed -n '6,7p' r.md", 'SECRET-B goes on\nSECRET-C goes on\n')])
        for one in records:
            one['timestamp'] = '2020-01-01T00:00:00.000Z'
        with open(changed, 'w') as file:
            file.write('## user\nAnother task\n\n## assistant\nDone.\n')
        self.assertNotIn('SECRET', self.render(records))

    def test_a_renderings_folder_that_cannot_be_listed_holds_no_other_rendering(self):
        text = '## user\nTask\n\n## assistant\n[thinking] SECRET-A starts\nSECRET-B\n\n## assistant\nThe answer\n'
        os.makedirs(self.path('locked'))
        with open(self.path('locked/r.md'), 'w') as file:
            file.write(text)
        # The folder may be entered but not read
        os.chmod(self.path('locked'), 0o311)
        self.addCleanup(os.chmod, self.path('locked'), 0o755)
        out = self.render(self.chain(f"The file {self.path('locked/r.md')} is your previous live context.",
                                     [(f"cat {self.path('locked/r.md')}", unmarked(text))]))
        self.assertNotIn('SECRET', out)
        self.assertIn('The answer', out)

    def test_a_file_in_a_renderings_folder_that_opens_with_no_record_is_no_rendering(self):
        handover = self.rendering('## user\nFix C319 now.\n\n## assistant\nDone with C319.\n')
        # A doc that quotes a rendering after lines of its own
        with open(self.path('doc.txt'), 'w') as file:
            file.write('How a rendering reads:\n\n## assistant\n[thinking] An example.\nThe example goes on.\n')
        out = self.render(self.chain(handover, [(f'grep -h "goes on" {self.folder.name}/*', 'The example goes on.\n')]))
        self.assertIn('[tool result] The example goes on.', out)

    def test_a_line_cut_inside_a_character_is_skipped(self):
        out = self.render([user('u1', None, 'Whole')], raw='{"type":"user","message":{"content":"Café'.encode()[:-1])
        self.assertIn('Whole', out)

    def test_images_and_file_attachments_show_as_marks(self):
        out = self.render([
            user('u1', None, [{'type': 'text', 'text': 'See this'}, {'type': 'image', 'source': {}}]),
            {'type': 'attachment', 'uuid': 'x1', 'parentUuid': 'u1',
             'attachment': {'type': 'nested_memory', 'displayPath': 'a/CLAUDE.md', 'content': 'Rule'}},
            {'type': 'attachment', 'uuid': 'x2', 'parentUuid': 'x1', 'attachment': {'type': 'date', 'date': 'now'}},
            {'type': 'attachment', 'uuid': 'x3', 'parentUuid': 'x2', 'attachment': {
                'type': 'instructions', 'files': [{'path': 'CLAUDE.md', 'type': 'Project', 'content': 'Rule'},
                                                  {'path': 'b/CLAUDE.md', 'type': 'Project', 'content': 'Rule'}]}},
            user('u2', 'x3', 'Next'),
        ])
        self.assertIn('[image]', out)
        self.assertIn('[attachment nested_memory: a/CLAUDE.md]', out)
        self.assertIn('[attachment instructions: CLAUDE.md, b/CLAUDE.md]', out)
        self.assertNotIn('date', out)
        self.assertNotIn('Rule', out)

    def test_a_path_that_holds_a_bracket_is_read_as_it_is(self):
        self.assertIn('Task', self.render([user('u1', None, 'Task')], name='a[1]/t.jsonl'))

    def test_a_pattern_that_matches_no_one_file_gives_the_usage(self):
        os.makedirs(self.path('session'))
        for pattern in (self.path('*.none'), self.path('sess*')):
            ran = subprocess.run([sys.executable, SCRIPT, pattern], capture_output=True, text=True)
            self.assertEqual(ran.returncode, 2)
            self.assertIn('usage', ran.stderr)


if __name__ == '__main__':
    unittest.main()
