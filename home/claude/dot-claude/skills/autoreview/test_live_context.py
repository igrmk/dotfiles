"""Tests of the live-context script, run on small transcripts:
python3 -B -m unittest test_live_context"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

FOLDER = os.path.dirname(os.path.abspath(__file__))
# For a run from another folder
sys.path.insert(0, FOLDER)
from test_findings import euc_jp_in

SCRIPT = os.path.join(FOLDER, 'live-context')
LEFT_OUT = '[tool result left out, as it may show thinking]'
LINE_LEFT_OUT = '[line left out, as it may show thinking]'
# The start of a line of thinking in renderings by older versions of the script,
# and a thinking part's field, put in the texts of these tests by names,
# so that no line of this file starts with the one or holds the other with a text
T = '[thinking] '
THINKING = 'thinking'


def user(uuid, parent, content):
    return {'type': 'user', 'uuid': uuid, 'parentUuid': parent, 'message': {'role': 'user', 'content': content}}


def assistant(uuid, parent, content, message_id=None):
    message = {'role': 'assistant', 'content': content, **({'id': message_id} if message_id else {})}
    return {'type': 'assistant', 'uuid': uuid, 'parentUuid': parent, 'message': message}


def use(tool_id, command):
    """Return a part that calls Bash with a command, or another tool given as its name and input."""
    name, value = ('Bash', {'command': command}) if isinstance(command, str) else command
    return {'type': 'tool_use', 'id': tool_id, 'name': name, 'input': value}


def call(uuid, parent, tool_id, command, message_id=None):
    return assistant(uuid, parent, [use(tool_id, command)], message_id)


def result(uuid, parent, tool_id, text):
    return user(uuid, parent, [{'type': 'tool_result', 'tool_use_id': tool_id, 'content': text}])


def boundary(uuid, metadata):
    return {'type': 'system', 'subtype': 'compact_boundary', 'uuid': uuid, 'parentUuid': None,
            'compactMetadata': metadata}


class LiveContext(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)

    def path(self, name):
        return os.path.join(self.folder.name, name)

    def write(self, name, text):
        """Write a file in the test's folder and return its path."""
        os.makedirs(os.path.dirname(self.path(name)), exist_ok=True)
        with open(self.path(name), 'w') as file:
            file.write(text)
        return self.path(name)

    def render(self, records, raw=b'', name='t.jsonl', env=None):
        """Return the rendering of a transcript of records, with raw bytes after them."""
        return self.run_on(records, raw, name, env).stdout

    def run_on(self, records, raw=b'', name='t.jsonl', env=None, timeout=None, stdin=None):
        """Return the run of the script on a transcript of records, with raw bytes after them,
        with the environment variables and the input given,
        failing when it runs past the timeout given."""
        os.makedirs(os.path.dirname(self.path(name)), exist_ok=True)
        with open(self.path(name), 'wb') as file:
            file.write(b''.join(json.dumps(one).encode() + b'\n' for one in records) + raw)
        ran = subprocess.run([sys.executable, SCRIPT, self.path(name)], capture_output=True, text=True,
                             env={**os.environ, **(env or {})}, timeout=timeout, stdin=stdin)
        self.assertEqual(ran.returncode, 0, ran.stderr)
        return ran

    def chain(self, steps):
        """Return a transcript's records that give a task, then make each call given,
        as `use` takes it, with the output given."""
        records = [user('u0', None, 'Task')]
        for i, (command, output) in enumerate(steps):
            records += [call(f'c{i}', records[-1]['uuid'], f't{i}', command), result(f'r{i}', f'c{i}', f't{i}', output)]
        return records

    def assertInOrder(self, texts, out):
        """Assert that a rendering shows each text given once, in the order given."""
        self.assertEqual([out.count(text) for text in texts], [1] * len(texts), out)
        self.assertEqual(sorted(texts, key=out.index), texts, out)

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
            call('a1', 'u1', 't1', 'one', 'm1'),
            call('a2', 'a1', 't2', 'two', 'm1'),
            result('r1', 'a1', 't1', 'out one'),
            result('r2', 'a2', 't2', 'out two'),
            assistant('a3', 'r2', 'Done'),
        ])
        for text in ('"one"', '"two"', 'out one', 'out two', 'Done'):
            self.assertIn(text, out)

    def test_parallel_calls_whose_results_come_in_reverse_order_are_kept(self):
        # The chain runs through the first call's result, past the second call and its result
        out = self.render([
            user('u1', None, 'Task'),
            call('a1', 'u1', 't1', 'one', 'm1'),
            call('a2', 'a1', 't2', 'two', 'm1'),
            result('r2', 'a2', 't2', 'out two'),
            result('r1', 'a1', 't1', 'out one'),
            assistant('a3', 'r1', 'Done'),
        ])
        self.assertInOrder(['"one"', '"two"', 'out two', 'out one', 'Done'], out)

    def test_a_preserved_segment_is_spliced_after_the_summary(self):
        out = self.render([
            user('k1', None, 'Kept task'),
            assistant('k2', 'k1', 'Kept result'),
            boundary('b', {'preservedSegment': {'headUuid': 'k1', 'anchorUuid': 's', 'tailUuid': 'k2'}}),
            user('s', 'b', 'The summary'),
            user('u4', 's', 'Task 4'),
        ])
        self.assertInOrder(['The summary', 'Kept task', 'Kept result', 'Task 4'], out)

    def test_kept_parallel_calls_of_a_preserved_segment_keep_their_results(self):
        # The chain from the last kept message runs through the first call's result alone
        out = self.render([
            user('k1', None, 'Kept task'),
            call('k2', 'k1', 't1', 'echo ONE', 'm1'),
            call('k3', 'k2', 't2', 'echo TWO', 'm1'),
            result('k4', 'k3', 't2', 'out TWO'),
            result('k5', 'k2', 't1', 'out ONE'),
            assistant('k6', 'k5', 'Kept result'),
            boundary('b', {'preservedSegment': {'headUuid': 'k1', 'anchorUuid': 's', 'tailUuid': 'k6'}}),
            user('s', 'b', 'The summary'),
            user('u4', 's', 'Task 4'),
        ])
        self.assertInOrder(['The summary', 'echo ONE', 'echo TWO', 'out TWO', 'out ONE', 'Task 4'], out)

    def test_a_preserved_segment_that_is_missing_shows_none_of_it_and_is_warned_of(self):
        # A chain from the last kept message that reaches no first one would run into the history
        for head, tail in (('k0', 'k2'), ('k1', 'k9')):
            ran = self.run_on([
                user('u1', None, 'Old task'),
                assistant('a1', 'u1', 'Old answer'),
                user('k1', 'a1', 'Kept task'),
                assistant('k2', 'k1', 'Kept result'),
                boundary('b', {'preservedSegment': {'headUuid': head, 'anchorUuid': 's', 'tailUuid': tail}}),
                user('s', 'b', 'The summary'),
                user('u4', 's', 'Task 4'),
            ])
            self.assertIn('messages the last compaction kept are missing', ran.stderr)
            self.assertNotIn('Old', ran.stdout)
            self.assertNotIn('Kept', ran.stdout)
            self.assertInOrder(['The summary', 'Task 4'], ran.stdout)

    def test_kept_messages_that_the_boundary_lists_follow_the_summary_once(self):
        # Metadata as Claude Code writes it,
        # keeping two messages from before the boundary
        # and two that came during the compaction and follow the summary in the transcript
        metadata = {'trigger': 'auto', 'preTokens': 306608, 'durationMs': 75155, 'postTokens': 19269,
                    'cumulativeDroppedTokens': 287339,
                    'preservedSegment': {'headUuid': 'k1', 'anchorUuid': 's', 'tailUuid': 'k4'},
                    'preservedMessages': {'anchorUuid': 's', 'uuids': ['k1', 'k2', 'k3', 'k4'],
                                          'allUuids': ['k1', 'k2', 'k3', 'k4', 'k5']}}
        out = self.render([
            user('u1', None, 'Old task'),
            assistant('k5', 'u1', 'Old answer'),
            user('k1', 'k5', 'Kept task'),
            assistant('k2', 'k1', 'Kept answer'),
            boundary('b', metadata),
            user('s', 'b', 'The summary'),
            user('k3', 's', 'Late kept task'),
            assistant('k4', 'k3', 'Late kept answer'),
            user('u5', 'k4', 'Task 5'),
        ])
        self.assertNotIn('Old', out)
        self.assertInOrder(['The summary', 'Kept task', 'Kept answer', 'Late kept task', 'Late kept answer', 'Task 5'],
                           out)

    def test_kept_messages_that_the_boundary_lists_show_once_and_missing_ones_are_warned_of(self):
        ran = self.run_on([
            user('k1', None, 'Kept task'),
            assistant('k2', 'k1', 'Kept answer'),
            boundary('b', {'preservedMessages': {'anchorUuid': 's', 'uuids': ['k1', 'k1', 'lost', 'k2']}}),
            user('s', 'b', 'The summary'),
        ])
        self.assertIn('some messages the last compaction kept are missing', ran.stderr)
        self.assertInOrder(['The summary', 'Kept task', 'Kept answer'], ran.stdout)

    def test_kept_messages_that_the_boundary_lists_keep_its_order(self):
        # The calls before their results, though the transcript puts each result after its call
        out = self.render([
            call('k1', None, 't1', 'echo ONE', 'm1'),
            result('k2', 'k1', 't1', 'out ONE'),
            call('k3', 'k1', 't2', 'echo TWO', 'm1'),
            result('k4', 'k3', 't2', 'out TWO'),
            boundary('b', {'preservedMessages': {'anchorUuid': 's', 'uuids': ['k1', 'k3', 'k2', 'k4']}}),
            user('s', 'b', 'The summary'),
            user('u5', 's', 'Task 5'),
        ])
        self.assertInOrder(['The summary', 'echo ONE', 'echo TWO', 'out ONE', 'out TWO', 'Task 5'], out)

    def test_only_the_last_compaction_shows(self):
        # Though the last boundary names a parent, so that the chain runs through the first one too
        out = self.render([
            user('u1', None, 'Old task'),
            boundary('b1', {'preservedMessages': {'anchorUuid': 's1', 'uuids': []}}),
            user('s1', 'b1', 'The first summary'),
            user('u2', 's1', 'Middle task'),
            assistant('a2', 'u2', 'Middle answer'),
            {**boundary('b2', {'preservedMessages': {'anchorUuid': 's2', 'uuids': ['a2']}}), 'parentUuid': 'u2'},
            user('s2', 'b2', 'The second summary'),
            user('u3', 's2', 'Task 3'),
        ])
        for text in ('Old task', 'The first summary', 'Middle task'):
            self.assertNotIn(text, out)
        self.assertInOrder(['The second summary', 'Middle answer', 'Task 3'], out)

    def test_kept_messages_of_a_boundary_that_names_no_summary_follow_the_boundary(self):
        out = self.render([
            user('k1', None, 'Kept task'),
            boundary('b', {'preservedMessages': {'uuids': ['k1']}}),
            user('u2', 'b', 'Task 2'),
        ])
        self.assertInOrder(['Kept task', 'Task 2'], out)

    def test_a_message_that_follows_the_kept_ones_keeps_the_summary(self):
        out = self.render([
            user('u1', None, 'Old task'),
            assistant('a1', 'u1', 'Old answer'),
            user('k1', 'a1', 'Kept task'),
            assistant('k2', 'k1', 'Kept result'),
            boundary('b', {'preservedSegment': {'headUuid': 'k1', 'anchorUuid': 's', 'tailUuid': 'k2'}}),
            user('s', 'b', 'The summary'),
            user('u4', 'k2', 'Task 4'),
        ])
        self.assertNotIn('Old', out)
        self.assertInOrder(['The summary', 'Kept task', 'Kept result', 'Task 4'], out)

    def test_a_missing_parent_is_warned_of_and_the_records_before_it_on_its_thread_show(self):
        ran = self.run_on([
            user('u1', None, 'Task one'),
            assistant('a1', 'u1', 'Answer one'),
            {**user('x1', None, 'Subagent task'), 'isSidechain': True},
            {**assistant('x2', 'x1', 'Subagent answer'), 'isSidechain': True},
            user('u3', 'lost', 'Task three'),
            assistant('a3', 'u3', 'Answer three'),
        ])
        self.assertIn('a message has no parent in the transcript', ran.stderr)
        self.assertNotIn('Subagent', ran.stdout)
        self.assertInOrder(['Task one', 'Answer one', 'Task three', 'Answer three'], ran.stdout)

    def test_a_record_written_twice_shows_once_in_its_first_copys_place_as_its_last_copy(self):
        out = self.render([
            user('u1', None, 'Task'),
            assistant('a1', 'u1', 'The first answer'),
            user('u2', 'a1', 'Next'),
            assistant('a1', 'u1', 'The answer'),
        ])
        self.assertNotIn('first', out)
        self.assertInOrder(['Task', 'The answer', 'Next'], out)

    def test_the_context_starts_from_the_sessions_own_newest_message(self):
        # A subagent's records after the session's own, as an older transcript holds them
        out = self.render([
            user('u1', None, 'Task'),
            assistant('a1', 'u1', 'Main answer'),
            {**user('x1', None, 'Subagent task'), 'isSidechain': True},
            {**assistant('x2', 'x1', 'Subagent answer'), 'isSidechain': True},
        ])
        self.assertIn('Main answer', out)
        self.assertNotIn('Subagent', out)
        # A subagent's own transcript, all of whose records are of its sidechain
        out = self.render([{**user('x1', None, 'Subagent task'), 'isSidechain': True}])
        self.assertIn('Subagent task', out)

    def test_thinking_parts_are_left_out_and_a_queued_prompt_is_the_users(self):
        out = self.render([
            user('u1', None, 'Task'),
            assistant('a1', 'u1', [{'type': 'thinking', THINKING: 'SECRET-T I should check.', 'signature': 'x'},
                                   {'type': 'redacted_thinking', 'data': 'SECRET-R'},
                                   {'type': 'text', 'text': 'The answer'}]),
            {'type': 'attachment', 'uuid': 'q1', 'parentUuid': 'a1',
             'attachment': {'type': 'queued_command', 'prompt': 'A queued task'}},
        ])
        self.assertNotIn('SECRET', out)
        self.assertInOrder(['## user\nTask', '## assistant\nThe answer', '## user\nA queued task'], out)

    def test_a_result_with_a_line_of_thinking_is_left_out_whole(self):
        # As reads of an older rendering show its passage of thinking, through any tool
        for output in (f'## user\nTask\n\n## assistant\n{T}SECRET-A\nSECRET-B\n\n## assistant\nThe answer',
                       f'     5\t{T}SECRET-A\n     6\tSECRET-B',
                       f'     5→{T}SECRET-A',
                       f'    12\t{T}SECRET-A',
                       f'[tool result] {T}SECRET-A',
                       f'[tool result]      1\t{T}SECRET-A',
                       f'/s/r.md:5:{T}SECRET-A\n/s/r.md-6-SECRET-B',
                       f'/s/r.md:5:1:{T}SECRET-A',
                       f'120:{T}SECRET-A',
                       f'< {T}SECRET-A\n< SECRET-B',
                       f'+{T}SECRET-A',
                       f'++ {T}SECRET-A',
                       f'-{T}SECRET-A',
                       f' {T}SECRET-A',
                       f'> {T}SECRET-A',
                       f'| {T}SECRET-A',
                       f'# {T}SECRET-A',
                       f'* {T}SECRET-A',
                       f'! {T}SECRET-A',
                       f'Lines\r{T}SECRET-A',
                       f'   5 │ {T}SECRET-A',
                       f'+     5\t{T}SECRET-A',
                       f'\x1b[35m/s/r.md\x1b[m:\x1b[32m5\x1b[m:{T}SECRET-A',
                       'Lines:\n[\x1b[01;31m\x1b[Kthinking\x1b[m\x1b[K] SECRET-A'):
            with self.subTest(output=output):
                out = self.render(self.chain([('show', output), ('date', 'Today')]))
                self.assertNotIn('SECRET', out)
                self.assertIn(f'## assistant\n[tool call Bash] {{"command": "show"}}\n\n## user\n{LEFT_OUT}', out)
                self.assertIn('[tool result] Today', out)

    def test_a_result_with_a_line_of_thinking_and_no_id_or_in_a_queued_prompt_is_left_out(self):
        part = {'type': 'tool_result', 'content': f'{T}SECRET-A'}
        out = self.render([
            user('u1', None, 'Task'),
            call('c1', 'u1', 't1', 'show'),
            user('r1', 'c1', [part, {**part, 'tool_use_id': ['t1']}, {**part, 'tool_use_id': 5}]),
            {'type': 'attachment', 'uuid': 'q1', 'parentUuid': 'r1',
             'attachment': {'type': 'queued_command', 'prompt': [{**part, 'tool_use_id': 't1'}]}},
        ])
        self.assertNotIn('SECRET', out)
        self.assertEqual(out.count(LEFT_OUT), 4)

    def test_a_result_that_names_thinking_only_inside_its_lines_is_kept(self):
        # As quotes of such lines and empty thinking fields do,
        # JSON strings that hold only the mark, a `grep` for the thinking field,
        # and lines shaped as a listing's when no rendering is known
        for output in ('A rendering marked a thought with a `[thinking] ` line.',
                       f'notes.md:3:Each {T}line opens a passage.',
                       f"x = '{T}'",
                       f"    ('notes/copy.md:5:{T}x', `r.md:5:{T}`)",
                       json.dumps({'type': 'thinking', THINKING: ''}),
                       json.dumps({'type': 'thinking', THINKING: '', 'signature': 'abc'}),
                       str({'type': 'thinking', THINKING: '', 'signature': 'abc'}),
                       json.dumps({'content': json.dumps({THINKING: ''})}),
                       str({THINKING: ''}), str({THINKING: str({'type': 'adaptive', 'display': 'summary'})}),
                       json.dumps({'content': json.dumps({THINKING: str({'type': 'adaptive', 'display': 'summary'})})}),
                       str({'model': 'm', THINKING: str({'type': 'adaptive'}), 'max_tokens': '1'}),
                       'thinking: none',
                       f'"{THINKING}": "adaptive",',
                       f"{{'{THINKING}': 'off'}}",
                       f'A field such as `"{THINKING}": "I will check"` holds a part\'s text.',
                       f'The test quotes "{T}x" in a sentence.', f'The mark - "{T}and so on" in prose.',
                       json.dumps({'text': f"('notes/copy.md:5:{T}x')"}),
                       f"""grep -n '"{THINKING}": "' notes.md""", f'grep -n "\\"{THINKING}\\": \\"" notes.md',
                       f'"{T}" opens a line of thinking in old renderings.',
                       json.dumps({'content': f'x\n{T}'}), json.dumps({'content': json.dumps({'x': T})}),
                       json.dumps({'content': json.dumps({'x': f'y\n{T}'})}),
                       f'''The field is '"{THINKING}": "' there.''', f'''grep -n "'{THINKING}': '" notes.py''',
                       ':6:x', '-6-x'):
            with self.subTest(output=output):
                out = self.render(self.chain([('show', output)]))
                self.assertIn(f'[tool result] {output}', out)
                self.assertNotIn('left out', out)

    def test_a_line_with_a_thinking_parts_text_or_a_line_of_thinking_in_raw_json_is_left_out(self):
        # As a `tail`, a `grep`, a `jq` or a Read of a transcript shows it,
        # in JSON, in a JSON string, nested or of its own, or in a repr,
        # with a text that opens with a `{` but is no whole `{…}`,
        # or any text that a signature field follows,
        # as one word, words over escaped line breaks or a `{…}`,
        # and with a text or a passage that opens with a quote and a word,
        # while the rest of the result and the other reads of the file show
        part = {'type': 'thinking', THINKING: 'SECRET-T I should check.'}
        braced = [{'type': 'thinking', THINKING: text, 'signature': 'abc'}
                  for text in ('{x} SECRET-T plan to check', '{"a": 1} is the shape SECRET-T should parse.',
                               '{cache} looks stale, so SECRET-T I should check.')]
        braced += [{'type': 'thinking', THINKING: text}
                   for text in ('{x} SECRET-T plan to check', '{a} {b} SECRET-T', '{a} goes before SECRET-T {b}')]
        signed = [{'type': 'thinking', THINKING: text, 'signature': 'abc'}
                  for text in ('SECRET-T', 'SECRET-T\nplan\ncheck', '{"SECRET-T": 1}')]
        quoted = {'type': 'thinking', THINKING: '"Review it" means SECRET-T.'}
        read = {'type': 'tool_result', 'content': f'     5\t{T}SECRET-A\n     6\tSECRET-B'}
        for line in (json.dumps({'message': {'content': [part]}}, separators=(',', ':')), '12:' + json.dumps(part),
                     json.dumps({'content': json.dumps(part)}), str([part]),
                     json.dumps(quoted), json.dumps({'content': json.dumps(quoted)}),
                     json.dumps(read), json.dumps({'content': json.dumps(read)}),
                     json.dumps({'text': f'{T}SECRET-A'}), json.dumps({'content': f'/s/r.md:5:{T}SECRET-A'}),
                     json.dumps({'content': f'| {T}SECRET-A'}),
                     str([{'type': 'thinking', THINKING: "SECRET-T I'll check."}]),
                     json.dumps({'content': f'\x1b[35m/s/r.md\x1b[m:6:{T}SECRET-A'}),
                     json.dumps(part).replace(f'"{THINKING}"', f'"\x1b[01;31m{THINKING}\x1b[m"'),
                     json.dumps({'content': f'\x1b[01;31m{T[:-1]}\x1b[m SECRET-A'}),
                     json.dumps({'content': f'x\r{T}SECRET-A'}),
                     json.dumps({'content': f'x\n     5→{T}SECRET-A'}, ensure_ascii=False),
                     json.dumps(f'{T}SECRET-A I should look.'), '  ' + json.dumps(f'{T}SECRET-A I should look.') + ',',
                     json.dumps([f'{T}SECRET-A']), json.dumps(['x', f'{T}SECRET-A']),
                     '     5→' + json.dumps(f'{T}SECRET-A I should look.') + ',',
                     json.dumps({'content': json.dumps({'x': f'{T}SECRET-A'})}),
                     *(json.dumps({'content': f'x\n{mark}{T}SECRET-A'})
                       for mark in ('     5→', '12→', '[tool result] ')),
                     *(json.dumps({'content': f'x\n{mark} {T}SECRET-A'}, ensure_ascii=False) for mark in '!+<>*#|│'),
                     *(json.dumps({'content': json.dumps(part, indent=indent)}) for indent in ('\t', 0)),
                     *(quote(f'"{THINKING}": "SECRET-T plan the fix"') for quote in (repr, json.dumps)),
                     *(mark + json.dumps(part, indent=0).split('\n')[2] for mark in ('     3→', '3:')),
                     '     5\t  ' + json.dumps(f'{T}SECRET-A plan') + ',',
                     str({THINKING: 'SECRET-T plan to check', 'x': 1}),
                     repr(f'## assistant\n{T}"SECRET-A" is what the user said'),
                     *(quote({key: f'{mark}{one}{mark} is what SECRET-T said'} if key else
                             f'## assistant\n{T}{mark}{one}{mark} is what SECRET-A said')
                       for one in ('a', '/a', '$S', '~/a', './a', '../a', '.claude/a')
                       for quote, key, mark in ((repr, '', '"'), (repr, THINKING, '"'), (json.dumps, THINKING, "'"))),
                     json.dumps({THINKING: '"…" is what SECRET-T said'}, ensure_ascii=False),
                     f'{{"{THINKING}": "\'SECRET-T\' is what the user said',
                     json.dumps(signed[0]).replace('", "signature', '" , "signature'),
                     *map(json.dumps, braced), *(json.dumps({'content': json.dumps(one)}) for one in braced),
                     *map(json.dumps, signed), *map(str, signed), json.dumps({'content': json.dumps(signed[0])}),
                     json.dumps({'content': json.dumps(part, indent=0).replace('\n', '\r')}),
                     *(mark + json.dumps(f'{T}SECRET-A plan') + end
                       for mark, end in (('+  ', ','), ('- ', ''), ('> ', ''), ('| ', ' |'), ('     5\t+  ', ','),
                                         ('   6 │   ', ','), ('6-  ', ','), ('12 ', ','), ('r.json-12-    ', ','),
                                         ('/s/r-1.json-12-', ','), ('dir/r.json-  ', ','),
                                         *((f'{one} ', ',') for one in '<*#!│')))):
            with self.subTest(line=line):
                path = self.path('agent-a1.jsonl')
                out = self.render(self.chain([(f'tail -n 2 {path}', f'Kept line\n{line}'),
                                              (f'cat {path}', 'Other read')]))
                self.assertNotIn('SECRET', out)
                self.assertIn(f'[tool result] Kept line\n{LINE_LEFT_OUT}\n', out)
                self.assertIn('[tool result] Other read', out)
        # Of pretty JSON, only the line of the thinking field
        out = self.render(self.chain([('jq . t.jsonl', json.dumps(part, indent=2))]))
        self.assertNotIn('SECRET', out)
        self.assertIn(f'[tool result] {{\n  "type": "thinking",\n{LINE_LEFT_OUT}\n}}', out)

    def test_each_result_of_a_call_that_names_a_rendering_whose_read_showed_thinking_is_left_out(self):
        # Reads of an older rendering, on disk or gone, by any tool,
        # by `~` and by a path that code quotes, also after a quoted variable,
        # in slices that start inside its passage,
        # before and after a read that shows it
        text = f'## user\nTask\n\n## assistant\n{T}SECRET-A\nSECRET-B\n\n## assistant\nThe answer\n'
        for folder in ('on-disk', 'gone'):
            with self.subTest(folder=folder):
                rendering, notes = self.write(f'{folder}/r.md', text), self.write(f'{folder}/notes.md', 'Notes\n')
                if folder == 'gone':
                    os.remove(rendering)
                out = self.render(self.chain([
                    (('Read', {'file_path': rendering, 'offset': 6}), '     6\tSECRET-B'),
                    (('Grep', {'pattern': '-', 'path': rendering, 'output_mode': 'content', '-n': True}),
                     f'5:{T}SECRET-A\n6:SECRET-B'),
                    (f'tail -n 1 {rendering} 2>/dev/null', 'The answer'),
                    (f'sed -n 6p ~/{folder}/r.md', 'SECRET-B'),
                    (f"""python3 -c "print(open('{rendering}', encoding='utf-8').read()[30:])""", 'SECRET-B'),
                    (f"""python3 -c "print(open('{rendering}','r').read()[30:])""", 'SECRET-B'),
                    (f"""python3 -c 'print([open(p).read()[30:] for p in ["{rendering}", "x"]])'""", 'SECRET-B'),
                    (f"""cat "$D"; python3 -c 'print([open(p).read()[30:] for p in ["{rendering}"]])'""",
                     'SECRET-B'),
                    (f'cat {notes} 2>/dev/null', 'Notes'),
                    (f'ls {self.path(folder)}', 'notes.md\nr.md'),
                ]), env={'HOME': self.folder.name})
                self.assertNotIn('SECRET', out)
                self.assertEqual(out.count(LEFT_OUT), 8)
                self.assertIn('[tool result] Notes', out)
                self.assertIn('[tool result] notes.md\nr.md', out)

    def test_what_a_call_that_showed_thinking_names_beside_a_rendering_is_no_rendering(self):
        # A doc on disk, a folder, a program, a saved log, `/dev/null`, a glob
        # and relative paths, as code and made-up transcripts hold them,
        # so that later calls that name them, or that give the glob, show
        text = f'## user\nTask\n\n## assistant\n{T}SECRET-A\n'
        doc, gone = self.write('doc.md', '# Doc\n'), self.path('gone')
        out = self.render(self.chain([
            (f"ls {gone}; {gone}/tool.py 2>/dev/null | tee {gone}/run.log; cat {doc} {gone}/*.md x/a.md; "
             "python3 -c \"open('b.md')\"", text),
            (f'cat {doc}', '# Doc'), (f'ls {gone}', 'Folder'), (f'cat {gone}/tool.py', 'Program'),
            (f'cat {gone}/run.log', 'Log'), ('echo x > /dev/null', 'Null'), (f'cat {gone}/notes.md', 'Notes'),
            ('cat x/a.md', 'Relative'), ('cat b.md', 'Code'), ('cat y/*.md', 'Glob'),
        ]))
        self.assertEqual(out.count(LEFT_OUT), 1)
        for line in ('# Doc', 'Folder', 'Program', 'Log', 'Null', 'Notes', 'Relative', 'Code', 'Glob'):
            self.assertIn(f'[tool result] {line}\n', out + '\n')

    def test_a_file_that_opens_with_a_record_and_holds_a_line_of_thinking_is_a_rendering(self):
        # Though no read of it shows the line, as slices that start inside its passage,
        # by a path under `~` too,
        # and so is a numbered copy of one, as a saved output of a `cat -n` or a Read of it,
        # and one rewritten since a read that showed the line,
        # while a file that holds only an escaped line, or that opens with no record, is none
        text = f'## user\nTask\n\n## assistant\n{T}SECRET-A\nSECRET-B\n\n## assistant\nThe answer\n'
        rendering = self.write('r.md', text)
        numbered, arrowed = (self.write(name, ''.join(f'{i:6}{mark}{line}\n'
                                                      for i, line in enumerate(text.split('\n'), 1)))
                             for name, mark in (('saved.txt', '\t'), ('saved-2.txt', '→')))
        new, notes = self.write('new.md', f'## user\n\\{T}x\n'), self.write('notes.md', f'# Notes\n{T}x\nThe end\n')
        rewritten = self.write('rewritten.md', '## user\nTask\n')
        self.write('home.md', text)
        out = self.render(self.chain([
            (('Read', {'file_path': rendering, 'offset': 6, 'limit': 1}), '     6\tSECRET-B'),
            (f'tail -n 1 {rendering}', 'The answer'), ('sed -n 6p ~/home.md', 'SECRET-B'),
            (f'cat {rewritten}', text), (f'sed -n 6p {rewritten}', 'SECRET-B'),
            (('Read', {'file_path': numbered, 'offset': 6, 'limit': 1}), '     6\t     6\tSECRET-B'),
            (('Read', {'file_path': arrowed, 'offset': 6, 'limit': 1}), '     6\t     6→SECRET-B'),
            (('Read', {'file_path': new}), '     1\t## user'),
            (f'tail -n 1 {notes}', 'The end'),
        ]), env={'HOME': self.folder.name})
        self.assertNotIn('SECRET', out)
        self.assertEqual(out.count(LEFT_OUT), 7)
        self.assertIn('[tool result]      1\t## user', out)
        self.assertIn('[tool result] The end', out)

    def test_a_call_that_gives_a_gone_renderings_name_is_left_out_whatever_the_folder(self):
        # After a read that showed its line of thinking,
        # by a path that starts with `/`, `~/` or a variable,
        # in a command that sets it, quotes it or lists it in a heredoc, an array or braces,
        # or in a Read:
        # by the name alone, after a `cd`, by a relative path, before each operator,
        # in escaped quotes, in code, by the Grep and the NotebookEdit tool,
        # and by globs that match the name,
        # while calls that give another name show, as a longer one,
        # or one that holds a NUL or half an emoji,
        # or that give a glob of marks alone or a character class that some Pythons raise on
        text = f'## user\nTask\n\n## assistant\n{T}SECRET-A\nSECRET-B\n'
        path = self.path('f/r.md')
        slices = [(command, 'SECRET-B') for command in (
            'sed -n 6p r.md', 'cd f && sed -n 6p r.md', 'sed -n 6p ../f/r.md', 'sed -n 6p "$E"/r.md',
            'sed -n 6p /x/{q.md,r.md}', "python3 -c \"print(open('r.md').read()[30:])\"",
            'sed -n 6p f/r.md|head -3', '(sed -n 6p f/r.md)', 'sed -n 6p f/r.md>&2', 'sed -n 6p <r.md',
            'sed -n 6p f/r.md&', 'echo `sed -n 6p f/r.md`', 'bash -c "sed -n 6p \\"f/r.md\\""',
            "xargs -a <(printf 'f/r.md\\n') sed -n 6p",
            ('Grep', {'pattern': '-', 'path': 'r.md', 'output_mode': 'content'}),
            ('NotebookEdit', {'notebook_path': '/x/r.md'}),
            'sed -n 6p /x/r*.md', "sed -n 6p '[qr].md'", 'sed -n 6p r.m?', 'sed -n 6p f/*r.m[a-d]',
            'sed -n 6p []r].md', 'sed -n 6p [!]].md', 'sed -n 6p [^]q].md', 'sed -n 6p [[:alpha:]].md',
            "find . -name '*.md' -exec sed -n 6p {} +", 'cat other/r.md')]
        others = {'cat f/r.md.bak': 'bak', 'cat f/r.md-old': 'old', 'cat f/xr.md': 'x', 'cat f/rxmd': 'dot',
                  'cat f/*.log': 'logs', 'ls *': 'glob', 'cat "$D"/*': 'folder', 'ls ????': 'marks',
                  "grep -c '[a-z]*' notes": 'class', "grep -oE '[\\w-\\.]+@|[z-a]x' notes": 'bad class',
                  'cat /x/a\x00b.md /x/\ud83d.md ~a\x00b/c.md ~\ud83d/c.md': 'odd'}
        shown = [(command, f'Other {name}') for command, name in others.items()]
        shown.append((('Bash', {'command': ['cat', 'r.md']}), 'Other list'))
        for read in (f'cat {path}', 'cat ~/f/r.md', 'cat $D/r.md', 'cat "$D/f/r.md"', 'cat "$D"/r.md',
                     'cat ${D}/r.md', f'F={path}; cat "$F"', f"cat <<'EOF' | xargs cat\n{path}\nEOF",
                     f'A=({path} x); cat "${{A[@]}}"', f'cat {{{path},/x/s.md}}',
                     f'python3 -c "print(open(\'{path}\').read())"',
                     ('Read', {'file_path': self.path('a b/r.md')}), ('Grep', {'pattern': '', 'path': path})):
            with self.subTest(read=read):
                out = self.render(self.chain([(read, text), *slices, *shown]), env={'HOME': self.folder.name})
                self.assertNotIn('SECRET', out)
                self.assertEqual(out.count(LEFT_OUT), 1 + len(slices))
                for _, line in shown:
                    self.assertIn(f'[tool result] {line}\n', out + '\n')

    def test_a_rendering_whose_path_holds_a_dollar_sign_is_left_out(self):
        text = f'## user\nTask\n\n## assistant\n{T}SECRET-A\nSECRET-B\n'
        for name in ('cost$.md', 'literal$test/r.md'):
            with self.subTest(name=name):
                rendering = self.write(name, text)
                out = self.render(self.chain([
                    (('Read', {'file_path': rendering, 'offset': 6}), '     6\tSECRET-B'),
                    (f"sed -n 6p '{rendering}'", 'SECRET-B')]))
                self.assertNotIn('SECRET', out)
                self.assertEqual(out.count(LEFT_OUT), 2)

    def test_a_path_with_a_variable_counts_as_gone_though_a_file_has_that_name(self):
        name = self.write('$D/r.md', 'An ordinary file.\n')
        text = f'## user\nTask\n\n## assistant\n{T}SECRET-A\n'
        out = self.render(self.chain([(f'cat {name}', text), ('sed -n 6p r.md', 'SECRET-B')]))
        self.assertNotIn('SECRET', out)

    def test_a_read_of_the_saved_output_of_a_result_left_out_is_left_out(self):
        # Of a read with no path, of a gone rendering's path,
        # or of a rendering's path that shows no thinking,
        # as a slice of it may start inside a passage of thinking,
        # or of a result with no ID,
        # whether a call names the saved output by its path, a relative one or a glob,
        # also by a path with a blank and in a queued prompt,
        # and of a read of a saved output whose own output is saved,
        # while reads of other saved outputs show
        saved, other = self.path('saved.txt'), self.path('other.txt')
        rendering = self.write('r.md', f'## user\nTask\n\n## assistant\n{T}SECRET-A\nSECRET-B\n')
        preview = '<persisted-output>\nOutput too large (99KB). Full output saved to: '
        for command, shown, odd in (('show', f'{T}SECRET-A', False), ('show', f'{T}SECRET-A', True),
                                    (f"cat {self.path('gone.md')}", f'{T}SECRET-A', False),
                                    (f'cat {rendering}', '## user', False)):
            with self.subTest(command=command, odd=odd):
                records = self.chain([
                    (command, f'{preview}{saved}\n\n{shown}'), ('list', f'{preview}{other}\n\nKept'),
                    (('Read', {'file_path': saved, 'offset': 6}), '     6\tSECRET-B'),
                    (f'cd {self.folder.name} && sed -n 6p saved.txt', 'SECRET-B'),
                    (f'sed -n 6p {self.folder.name}/s*.txt', 'SECRET-B'),
                    (f'sed -n 6p {other}', 'Other kept')])
                if odd:
                    del records[2]['message']['content'][0]['tool_use_id']
                out = self.render(records)
                self.assertNotIn('SECRET', out)
                self.assertEqual(out.count(LEFT_OUT), 4)
                self.assertIn('[tool result] Other kept', out)
        for saved in (self.path('my files/saved.txt'), self.path('my saved.txt')):
            records = self.chain([('show', f'{preview}{saved}\n\n{T}SECRET-A'),
                                  (('Read', {'file_path': saved, 'offset': 6}), '     6\tSECRET-B')])
            queued = [{**record, 'type': 'attachment', 'message': None, 'attachment': {
                'type': 'queued_command', 'prompt': record['message']['content']}} for record in records[-2:]]
            for shape in (records, records[:-2] + queued):
                with self.subTest(saved=saved, queued=shape is not records):
                    out = self.render(shape)
                    self.assertNotIn('SECRET', out)
                    self.assertEqual(out.count(LEFT_OUT), 2)
        first, second = self.path('s1.txt'), self.path('s2.txt')
        out = self.render(self.chain([
            (f'tail -n +2 {rendering}', f'{preview}{first}\n\nTask'),
            (f'sed -n 5,7p {first}', f'{preview}{second}\n\nSECRET-B'),
            (('Read', {'file_path': second}), '     1\tSECRET-B')]))
        self.assertNotIn('SECRET', out)
        self.assertEqual(out.count(LEFT_OUT), 3)

    def test_a_listing_that_shows_a_renderings_lines_after_its_path_is_left_out(self):
        # As a `grep -rn`, an `rg` or the Grep tool of its folder lists them, after other files too,
        # by any path of its name, which may hold a blank when it starts with `/`, `./` or `../`,
        # with colors, with context lines,
        # and as a read or a `grep -n` of a saved listing shows them,
        # while listings of other files and mentions of its path that list none of its lines show
        gone = self.path('gone')
        listed = (f'{gone}/n.md:1:B\n{gone}/r.md:6:SECRET-B', f'{gone}/my dir/r.md:6:SECRET-B',
                  f'{gone}/r.md-6-SECRET-B', f'{gone}/r.md:SECRET-B',
                  f'\x1b[35m{gone}/r.md\x1b[m\x1b[36m:\x1b[m6:SECRET-B', './r.md:6:SECRET-B',
                  'r.md:6:SECRET-B', 'f/r.md:6:SECRET-B', '../f/r.md:6:SECRET-B', './my dir/sub/r.md:6:SECRET-B',
                  '../../my dir/r.md:6:SECRET-B', './r.md-16-SECRET-B', '    16\tf/r.md:6:SECRET-B',
                  f'     1\t{gone}/r.md:6:SECRET-B', f'     1→{gone}/r.md:6:SECRET-B',
                  f'1:{gone}/r.md:6:SECRET-B')
        shown = (f'{gone}/r.md.bak:3:x\n{gone}/r.md-old:3:x\n{gone}/r.md2:3:x\n{gone}/xr.md:3:x\n{gone}/rxmd:3:x',
                 f'- Path: {gone}/r.md:6\nWrote {gone}/r.md: 12 lines.\n{gone}/r.md-1\n{gone}/r.md-2.txt:3:x')
        out = self.render(self.chain([(('Read', {'file_path': f'{gone}/r.md'}), f'     5\t{T}SECRET-A'),
                                      *(('grep -rn B .', one) for one in listed + shown)]))
        self.assertNotIn('SECRET', out)
        self.assertEqual(out.count(LEFT_OUT), 1 + len(listed))
        for one in shown:
            self.assertIn(f'[tool result] {one}', out)

    def test_no_rendering_holds_a_line_of_thinking_so_the_next_keeps_every_read_of_it(self):
        # As a session that quotes one, in color too,
        # in a message, a call, an attachment's path or a part's type writes it,
        # while a thinking part's text that it quotes costs a read of the rendering only its line
        quote = json.dumps({'type': 'thinking', THINKING: 'SECRET-Z I should check.'})
        # A mark with colors inside it, plain or escaped, which keeps them,
        # as the rest of a message keeps its colors
        colored = f'[\x1b[01;31m\x1b[K{THINKING}\\u001b[m\x1b[K]\x1b[m \\u001b[35m'
        first = self.render([
            user('u1', None, f'Feed it this line:\n{T}SECRET-X'),
            call('c1', 'u1', 't1', f'cat <<EOF\n{T}x\nEOF'),
            result('r1', 'c1', 't1', 'x'),
            assistant('a1', 'r1', [{'type': 'text', 'text': f'The cache is never cleared.\n{T}SECRET-Y\n{quote}'}]),
            {'type': 'attachment', 'uuid': 'x1', 'parentUuid': 'a1',
             'attachment': {'type': 'file', 'displayPath': f'notes.md\n{T}SECRET-W'}},
            user('u2', 'x1', [{'type': 'text', 'text': f'In {colored}:\n{colored} SECRET-V'},
                              {'type': f'\n{T}SECRET-U'}]),
        ])
        for secret in ('X', 'W', 'U'):
            self.assertIn(f'\\{T}SECRET-{secret}', first)
        self.assertIn(f'In \\{colored}:\n\\{colored} SECRET-V', first)
        rendering = self.write('r1.md', first)
        lines = [f'{i:6}\t{line}' for i, line in enumerate(first.split('\n'), 1)]
        out = self.render(self.chain([(('Read', {'file_path': rendering, 'limit': 5}), '\n'.join(lines[:5])),
                                      (('Read', {'file_path': rendering, 'offset': 6}), '\n'.join(lines[5:]))]))
        shown = [LINE_LEFT_OUT if 'SECRET-Z' in line else line for line in lines]
        self.assertIn('[tool result] ' + '\n'.join(shown[:5]) + '\n', out)
        self.assertIn('[tool result] ' + '\n'.join(shown[5:]), out)
        self.assertNotIn('SECRET-Z', out)

    def test_reads_of_this_script_its_tests_and_its_skill_are_kept(self):
        # As the reviewers of this script read them
        for name in ('live-context', 'test_live_context.py', 'SKILL.md'):
            with self.subTest(name=name):
                path = os.path.join(FOLDER, name)
                with open(path) as file:
                    lines = file.read().split('\n')
                numbered = '\n'.join(f'{i:6}\t{line}' for i, line in enumerate(lines, 1))
                listed = '\n'.join(f'{path}:{i}:{line}' for i, line in enumerate(lines, 1) if 'thinking' in line)
                out = self.render(self.chain([(('Read', {'file_path': path}), numbered),
                                              (f'grep -n thinking {path}', listed)]))
                self.assertIn(f'## user\n[tool result] {numbered}\n\n', out)
                self.assertIn(f'## user\n[tool result] {listed}', out)

    def test_a_long_run_of_marks_escapes_or_shifts_renders_at_once(self):
        # Or of blanks, of a table's dashes or of `../`, after a read that showed a rendering,
        # or a command of many assignment lines, blank lines, paths after variables,
        # escaped quotes or a glob's marks
        output = '\n'.join(['- ' * 100000 + 'x', ':' * 200000, '1:' * 100000, 'a-' * 100000 + ' x', '\\t' * 40000,
                            *('\\' * 200000 + end for end in ('n', '"' + THINKING, 'u001b')),
                            ' ' * 64000 + 'x', '\t' * 32000 + 'x', '    33\t| ' + '-' * 60 + ' |',
                            '-' * 200000 + 'x', '1' * 200000 + 'x', '../' * 60000 + 'x'])
        shifts = 'cat > x.cpp <<EOF\n' + 'std::cout << x << std::endl;\n' * 5000
        self.run_on(self.chain([(f"cat {self.path('gone.md')}", f'{T}x'), ('show', output),
                                (shifts, 'Wrote'), ('A=1\n' * 16000 + 'make', 'Made'),
                                ('\n' * 100000 + 'make', 'Made'), ('"$S"/a ' * 60000, 'Read'),
                                ('echo ' + '\\"x\\" ' * 40000, 'x'), ('A="x\\"y"\n' * 40000, ''),
                                ('[' * 100000 + ' ' + '*a' * 50000, '')]), timeout=60)

    def test_a_chain_of_reads_of_saved_outputs_among_many_renders_at_once(self):
        # Each read of a saved output saved too, beside a long listing of other files,
        # in a deep folder
        folder = self.path('folder/' * 8)
        saved = [f'{folder}saved-{i}.txt' for i in range(200)]
        chain = [f'{folder}chain-{i}.txt' for i in range(100)]
        preview = '<persisted-output>\nOutput too large (99KB). Full output saved to: '
        out = self.run_on(self.chain([
            *((f'show {i}', f'{preview}{one}\n\n{T}SECRET-A') for i, one in enumerate(saved)),
            *((f'sed -n 1,9p {before}', f'{preview}{one}\n\nSECRET-B')
              for before, one in zip([saved[0], *chain], chain)),
            ('grep -rn x .', '\n'.join(f'{folder}other-{i}.txt:{i}: A line' for i in range(6000)))]),
            timeout=60).stdout
        self.assertNotIn('SECRET', out)
        self.assertEqual(out.count(LEFT_OUT), 300)

    def test_a_pipe_or_the_input_that_a_call_names_is_not_read(self):
        # As opening a pipe waits for a writer,
        # and `/dev/stdin` may share its offset with the script's input,
        # by its path or through a link
        os.mkfifo(self.path('pipe')), os.symlink('/dev/stdin', self.path('input'))
        with open(self.write('input.txt', '## user\nInput\n')) as stdin:
            self.run_on(self.chain([(f"cat {self.path('pipe')} /dev/stdin /dev/fd/0 {self.path('input')}", 'Out')]),
                        timeout=10, stdin=stdin)
            self.assertEqual(os.lseek(stdin.fileno(), 0, os.SEEK_CUR), 0)

    def test_records_of_odd_shapes_show_what_they_can(self):
        out = self.render([
            user('u1', None, ['A bare string', {'type': 'text', 'text': None}, {'type': 'text', 'text': 'Real text'}]),
            {'type': 'user', 'uuid': 'u2', 'parentUuid': 'u1', 'message': 'oops'},
            assistant('a1', 'u2', [{'type': 'tool_use', 'id': 't1', 'name': 'Bash', 'input': 'ls'},
                                   {'type': 'tool_use', 'id': 't2', 'name': 'Read', 'input': ['odd']}]),
            user('r1', 'a1', [{'type': 'tool_result', 'tool_use_id': 't1', 'content': 5},
                              {'type': 'tool_result', 'tool_use_id': 't2', 'content': ['bare', {'type': 'text'}]}]),
            {'type': 'attachment', 'uuid': 'x1', 'parentUuid': 'r1', 'attachment': 'oops'},
            {'type': 'attachment', 'uuid': 'x2', 'parentUuid': 'x1', 'attachment': {'type': 'memory', 'files': 'oops'}},
            {'type': 'attachment', 'uuid': 'q1', 'parentUuid': 'x2',
             'attachment': {'type': 'queued_command', 'prompt': ['A bare prompt', {'type': 'text', 'text': 'Queued'}]}},
        ])
        self.assertInOrder(['Real text', '[tool call Bash] "ls"', '[tool call Read] ["odd"]', 'Queued'], out)
        self.assertNotIn('bare', out)

    def test_an_id_that_is_no_string_is_no_id(self):
        for odd in (['x'], {'x': 1}):
            with self.subTest(odd=odd):
                out = self.render([
                    user('u1', None, 'Task'),
                    assistant('a1', 'u1', [{'type': 'tool_use', 'id': odd, 'name': 'Bash', 'input': {}}], odd),
                    user('r1', 'a1', [{'type': 'tool_result', 'tool_use_id': odd, 'content': 'Out'}]),
                    {**user('x1', 'r1', 'Odd'), 'uuid': odd},
                    assistant('a2', 'r1', 'Done'),
                ])
                self.assertInOrder(['Task', '[tool call Bash]', 'Out', 'Done'], out)
                out = self.render([
                    user('k1', None, 'Kept task'),
                    {**user('k2', odd, 'Kept odd task')},
                    boundary('b', {'preservedMessages': {'anchorUuid': odd, 'uuids': [odd, 'k1']}}),
                    user('s', 'b', 'The summary'),
                ])
                self.assertInOrder(['Kept task', 'The summary'], out)
                self.assertIn('Orphan', self.render([user('u1', None, 'Task'), user('u2', odd, 'Orphan')]))
                # A listing of a rendering, which goes as one with an ID goes,
                # beside a result that shows
                listed = self.chain([(('Read', {'file_path': '/s/r.md'}), f'     5\t{T}SECRET-A')])
                listed += [result('r', listed[-1]['uuid'], odd, '/s/r.md:6:SECRET-B'), result('k', 'r', odd, 'Kept')]
                out = self.render(listed)
                self.assertNotIn('SECRET', out)
                self.assertEqual(out.count(LEFT_OUT), 2)
                self.assertIn('[tool result] Kept', out)
                self.assertInOrder(['Kept task', 'New task'], self.render([
                    user('k1', None, 'Kept task'),
                    boundary('b', {'preservedMessages': {'anchorUuid': odd, 'uuids': ['k1']}}),
                    user('s', 'b', 'The summary'),
                    user('n', 'k1', 'New task'),
                ]))
                for segment in ({'headUuid': 'k1', 'anchorUuid': 's', 'tailUuid': odd},
                                {'headUuid': odd, 'anchorUuid': 's', 'tailUuid': 'k2'}):
                    self.assertIn('The summary', self.render([
                        user('k1', None, 'Kept task'),
                        user('k2', odd, 'Kept odd task'),
                        boundary('b', {'preservedSegment': segment}),
                        user('s', 'b', 'The summary'),
                    ]))

    def test_a_lone_surrogate_prints_as_a_mark(self):
        # As a JSON escape of half an emoji gives it
        self.assertIn('Half an emoji ? here', self.render([user('u1', None, 'Half an emoji \ud83d here')]))

    def test_it_prints_utf_8_in_any_locale(self):
        # Its path too, also in a locale whose encoding cannot hold it, made here where it can be
        path = self.path('café—日本語.jsonl')
        with open(path, 'w') as file:
            file.write(json.dumps(user('u1', None, 'Café — готово, half \ud83d')))
        made = [(one, '') for one in euc_jp_in(self.path(''))]
        # By its own first line, which asks for Python's UTF-8 mode
        # whatever encoding the streams are given
        for locale, encoding in [('C', ''), ('C', 'ascii'), ('C', 'latin1'), *made]:
            ran = subprocess.run([SCRIPT, path], capture_output=True, encoding='utf-8',
                                 env=dict(os.environ, LOCPATH=self.path(''), LC_ALL=locale, PYTHONUTF8='0',
                                          PYTHONCOERCECLOCALE='0', PYTHONIOENCODING=encoding))
            self.assertEqual((ran.returncode, ran.stderr), (0, ''))
            self.assertIn('Café — готово, half ?', ran.stdout)

    def test_a_line_cut_inside_a_character_is_skipped(self):
        out = self.render([user('u1', None, 'Whole')], raw='{"type":"user","message":{"content":"Café'.encode()[:-1])
        self.assertIn('Whole', out)

    def test_images_documents_and_file_attachments_show_as_marks(self):
        out = self.render([
            user('u1', None, [{'type': 'text', 'text': 'See this'}, {'type': 'image', 'source': {}},
                              {'type': 'document', 'source': {}}]),
            {'type': 'attachment', 'uuid': 'x1', 'parentUuid': 'u1',
             'attachment': {'type': 'nested_memory', 'displayPath': 'a/CLAUDE.md', 'content': 'Rule'}},
            {'type': 'attachment', 'uuid': 'x2', 'parentUuid': 'x1', 'attachment': {'type': 'date', 'date': 'now'}},
            {'type': 'attachment', 'uuid': 'x3', 'parentUuid': 'x2', 'attachment': {
                'type': 'instructions', 'files': [{'path': 'CLAUDE.md', 'type': 'Project', 'content': 'Rule'},
                                                  {'path': 'b/CLAUDE.md', 'type': 'Project', 'content': 'Rule'}]}},
            user('u2', 'x3', 'Next'),
        ])
        self.assertIn('[image]\n[document]', out)
        self.assertIn('[attachment nested_memory: a/CLAUDE.md]', out)
        self.assertIn('[attachment instructions: CLAUDE.md, b/CLAUDE.md]', out)
        self.assertNotIn('date', out)
        self.assertNotIn('Rule', out)

    def test_a_path_that_holds_a_bracket_is_read_as_it_is(self):
        self.assertIn('Task', self.render([user('u1', None, 'Task')], name='a[1]/t.jsonl'))

    def test_a_pattern_that_matches_no_one_file_gives_the_usage(self):
        os.makedirs(self.path('session'))
        self.write('a.jsonl', ''), self.write('b.jsonl', '')
        for pattern in (self.path('*.none'), self.path('sess*'), self.path('*.jsonl')):
            ran = subprocess.run([sys.executable, SCRIPT, pattern], capture_output=True, text=True)
            self.assertEqual(ran.returncode, 2)
            self.assertIn('usage', ran.stderr)


if __name__ == '__main__':
    unittest.main()
