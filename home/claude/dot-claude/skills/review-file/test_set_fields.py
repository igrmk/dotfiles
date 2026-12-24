import itertools
import json
import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'set-fields')

REVIEW = '''# Review

- Header item

## Status

Nothing to post.

Open: A1, B2

Fixed: C3

## Findings

### A1. First
- Status: open
- Category: correctness
- Severity: minor
- Round: 1
- Path: a.py:1
- Details: Text of A1.
- Failure: It fails.
- Fix: Change it.

### B2. Second
- Status: open
- Category: style
- Severity: minor
- Path: b.py:2
- Details: Text of B2,
  on two lines.
- Fix: Change it too.

```
### Quoted
- Status: open
```

### C3. Third
- Status: fixed
- Category: docs
- Severity: minor
- Path: c.py:3
- Details: Text of C3.
- Fix: Changed in abc123.
'''
# With no fenced code in it
PLAIN = REVIEW.replace('\n```\n### Quoted\n- Status: open\n```\n', '')
# Its first finding, whole
A1 = PLAIN[PLAIN.index('### A1.'):PLAIN.index('\n### B2.')]


def run(text, *args, seconds=60):
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, 'a.review')
        with open(path, 'w', newline='') as file:
            file.write(text)
        done = subprocess.run(
            [sys.executable, SCRIPT, path, *args], capture_output=True, text=True, timeout=seconds)
        with open(path, newline='') as written:
            # No call leaves a file beside the review file
            assert os.listdir(folder) == ['a.review'], os.listdir(folder)
            return done, written.read()


def finding(text, id):
    start = text.index(f'### {id}.')
    end = text.find('\n### ', start + 1)
    return text[start:end if end != -1 else len(text)]


class SetFieldsTest(unittest.TestCase):
    def test_status_and_status_lines(self):
        done, text = run(REVIEW, 'A1', 'status', 'Fixed', 'B2', 'status', 'declined')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('### A1. First\n- Status: fixed\n', text)
        self.assertIn(
            '## Status\n\nNothing to post.\n\nFixed: A1, C3\n\nDeclined: B2\n\n## Findings', text)
        # A number of theirs that no heading has drops out, as a removed finding's
        for status in ['Open: A1, B2 \t', 'Open: A1, B2, Z9', 'Fixed: Z1 to Z7, C3\n\nOpen: A1, B2',
                       'Open:A1,\nZ1\nto Z7', 'Open: A1, Z1 to\nZ7']:
            done, text = run(REVIEW.replace('Open: A1, B2', status), 'B2', 'status', 'fixed')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn(
                '## Status\n\nNothing to post.\n\nOpen: A1\n\nFixed: B2, C3\n\n## Findings', text)
        # A status is all that follows the colon,
        # with the spaces, tabs and `\r` at its ends taken off, as the plugin reads it
        for line in ['- Status:fixed', '- Status: fixed \t', '- Status:\rfixed']:
            done, text = run(REVIEW.replace('- Status: fixed', line), 'B2', 'status', 'fixed')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('Open: A1\n\nFixed: B2, C3\n', text)

    def test_status_lines_wrap_at_100_columns(self):
        many = REVIEW + ''.join(
            f'\n### D{n}. More\n- Status: open\n- Path: d.py:{n}\n' for n in range(1, 31))
        done, text = run(many)
        self.assertEqual(done.returncode, 0, done.stderr)
        status = text[text.index('Open: '):text.index('\n\nFixed')].split('\n')
        # Each line ends where the next number would pass 100 columns
        self.assertEqual([line.split()[-1] for line in status], ['D19,', 'D30'])
        # The lines that continue a status line go with it
        self.assertEqual(run(text)[1], text)

    def test_new_fields_go_after_path_in_order_keeping_their_lines(self):
        progress = 'Half done, ' * 10
        done, text = run(
            REVIEW, 'A1', 'progress', progress, 'A1', 'accepted', 'Fine as is.',
            'A1', 'declined', 'Nothing calls it,\nas said.', 'A1', 'disputed', 'It does.')
        self.assertEqual(done.returncode, 0, done.stderr)
        labels = [line.split(':')[0] for line in finding(text, 'A1').split('\n')
                  if line.startswith('- ')]
        self.assertEqual(labels[4:10], [
            '- Path', '- Declined', '- Disputed', '- Accepted', '- Progress', '- Details'])
        self.assertIn('- Declined: Nothing calls it,\n  as said.\n', text)
        self.assertIn(f'- Progress: {progress}\n', text)

    def test_a_new_status_goes_after_the_heading_and_a_new_fix_after_the_last_field(self):
        outside = REVIEW + (
            '\n### XIG1. From outside\n- Category: style\n- Severity: minor\n- Path: x.py:1\n'
            '- Details: It reads badly.\n\n#### Notes\n\n- Raised by: Igor.\n')
        done, text = run(outside, 'XIG1', 'status', 'fixed', 'XIG1', 'fix', 'Reworded.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('### XIG1. From outside\n- Status: fixed\n- Category: style\n', text)
        self.assertTrue(text.endswith(
            '- Details: It reads badly.\n- Fix: Reworded.\n\n#### Notes\n\n- Raised by: Igor.\n'))
        self.assertIn('Fixed: C3, XIG1', text)

    def test_fenced_code_holds_no_field_and_ends_no_finding(self):
        quoting = REVIEW.replace(
            '- Details: Text of A1.\n- Failure: It fails.\n- Fix: Change it.\n',
            '- Details: Text of A1, quoting:\n\n'
            '  ````md\n  ```sh\n  # Build it\n  ```\n  - Fix: Example.\n  ````\n'
            '\n- Failure: It fails, as this shows:\n  ```\n  - Declined: Quoted.\n  ```\n- Fix: Change it.\n')
        done, text = run(quoting, 'A1', 'fix', 'Done.', 'A1', 'progress', 'Half done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Path: a.py:1\n- Progress: Half done.\n- Details:', text)
        self.assertIn('  - Fix: Example.\n  ````\n', text)
        self.assertTrue(finding(text, 'A1').endswith(
            '  - Declined: Quoted.\n  ```\n- Fix: Done.\n'))
        # A new field goes below the fenced code of the last one
        done, text = run(
            quoting.replace('- Fix: Change it.\n', ''),
            'A1', 'fix', 'Done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(finding(text, 'A1').endswith(
            '  - Declined: Quoted.\n  ```\n- Fix: Done.\n'))
        # Inline code at a line's start opens no fence
        done, text = run(REVIEW.replace(
            '- Failure: It fails.\n', '```a``` is inline code.\n- Failure: It fails.\n'))
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('Open: A1, B2\n\nFixed: C3\n', text)

    def test_a_findings_heading_in_a_code_fence_fails_the_call(self):
        # As a fence left open at a line's start may hide it, whatever its number
        # and whatever stands under it
        swallows = PLAIN.replace('Change it.\n', 'Run:\n```sh\nmake\n').replace(
            'on two lines.\n', 'on two lines:\n```sh\nmake\n```\n')
        prose = PLAIN.replace('Change it.\n', 'Run:\n```sh\nmake\n\n### 2. Second\nIt fails.\n```\n')
        digits = prose.replace('### 2.', '### G\u0662.')
        label = prose.replace('### 2.', '### XIG2.')
        example = REVIEW.replace('### Quoted', '### A12. <summary>')
        quote = REVIEW.replace('### Quoted', '### A1. Quoted')
        install = REVIEW.replace('### Quoted', '### 1. Install')
        for text, args, line in [
                (swallows, (),                         '### B2. Second'),
                (swallows, ('A1', 'fix', 'Done.'),     '### B2. Second'),
                (swallows, ('B2', 'status', 'fixed'),  '### B2. Second'),
                (prose,    ('A1', 'fix', ''),          '### 2. Second'),
                (label,    ('A1', 'status', 'fixed'),  '### XIG2. Second'),
                (digits,   ('A1', 'fix', 'Done.'),     '### G\u0662. Second'),
                (example,  (),                         '### A12. <summary>'),
                (quote,    ('B2', 'status', 'fixed'),  '### A1. Quoted'),
                (install,  ('B2', 'fix', 'Done.'),     '### 1. Install')]:
            done, written = run(text, *args)
            self.assertIn(f'set-fields: a code fence holds "{line}", so close the fence, or indent it '
                          'with its code, under a line of text that is not indented where no field '
                          'holds it;', done.stderr)
            self.assertIn('unchanged', done.stderr)
            self.assertEqual(written, text)
        # But not one of another level, as a shell comment
        steps = PLAIN.replace('Change it.\n', 'Run:\n```sh\n# 1. Build\n## A2. Test\nmake\n```\n')
        done, written = run(steps, 'A1', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('# 1. Build\n## A2. Test\n', written)
        # Nor one that is indented with its fence, which goes with its field
        indented = PLAIN.replace('Change it.\n', 'Write:\n  ```md\n  ### B2. Quoted\n  - Status: open\n  ```\n')
        done, written = run(indented, 'B2', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('  ### B2. Quoted\n', written)
        done, written = run(indented, 'A1', 'fix', 'Done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertNotIn('Quoted', written)

    def test_an_edit_leaves_a_fence_at_a_lines_start_below_its_field(self):
        # As it may hold a field that a fence left open hides, or be a comment's `suggestion` block
        code = '```sh\nmake\n- Round: this\n```\n'
        hides = PLAIN.replace('- Path: a.py:1\n', f'- Path: a.py:1\n- Declined: Not with:\n{code}')
        for text, field in [('Not needed.', '- Declined: Not needed.\n'), ('', '')]:
            done, written = run(hides, 'A1', 'declined', text)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(written, hides.replace('- Declined: Not with:\n', field))

    def test_an_edit_fails_of_a_field_that_only_a_fence_holds(self):
        # Left open in an earlier field, and closed by the closing fence of the hidden one's code
        hides = PLAIN.replace('- Failure: It fails.\n- Fix: Change it.\n', (
            '- Failure: Run:\n```sh\nmake\n- Fix: Built with:\n```sh\nmake -k\n```\n'))
        self.assertNotEqual(hides, PLAIN)
        # Whether a new one would go below the hidden one, as a Fix does, or above it
        for label in ['Fix', 'Declined']:
            hidden = hides.replace('- Fix: Built', f'- {label}: Built')
            for text in ['Done.', '']:
                done, written = run(hidden, 'A1', 'status', 'fixed', 'A1', label, text)
                self.assertIn(f'set-fields: A1: a code fence holds "- {label}: Built with:", '
                              'so close the fence, or indent it', done.stderr)
                self.assertEqual(written, hidden)
        # But not of another field, which goes to its place, nor of another finding's
        done, written = run(hides, 'A1', 'declined', 'Not needed.', 'C3', 'fix', '', 'C3', 'fix', 'Done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Path: a.py:1\n- Declined: Not needed.\n', written)
        below = REVIEW.replace('### Quoted\n', '- Fix: Quoted.\n').replace('- Fix: Change it.\n', '')
        done, written = run(below, 'A1', 'fix', 'Done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Failure: It fails.\n- Fix: Done.\n', written)

    def test_a_fence_that_never_closes_fails_the_call(self):
        # As a later edit's fence may close it over the fields between them,
        # and a heading that a later fence quotes reads as a finding's
        opens = PLAIN.replace('Text of A1.\n', 'Run:\n~~~sh\nmake\n')
        quotes = opens.replace('Change it too.\n', 'Write:\n```\n### 2. Example\n- Status: open\n```\n')
        for text in [opens, quotes, f'{PLAIN}~~~sh', f'{PLAIN}~~~sh\n', f'{PLAIN}  ~~~sh', f'{PLAIN}  ~~~sh\n',
                     f'{PLAIN}  ~~~sh\n  make\n\n  make check\n']:
            line = next(i for i, one in enumerate(text.split('\n')) if '~~~sh' in one)
            fence = text.split('\n')[line]
            for args in [(), ('A1', 'fix', 'Run:\n~~~\nmake check\n~~~'), ('C3', 'fix', 'Done.')]:
                done, written = run(text, *args)
                self.assertIn(f'set-fields: the code fence "{fence}" of line {line + 1}, or one above it, '
                              'never closes;', done.stderr)
                self.assertEqual(written, text)

    def test_a_line_indented_less_than_the_open_fence_above_it_fails_the_call(self):
        # As the list item that holds the fence ends there, before the next field, a suggestion
        # or a line of code that is indented too little
        field = PLAIN.replace('Text of A1.\n', 'Run:\n  ~~~sh\n  make\n')
        above = PLAIN + '\n### A5. a.md:4\n- Status: open\n- Fix: Run:\n  ~~~sh\n  make\n\n~~~suggestion\nx\n~~~\n'
        code = PLAIN.replace('Text of A1.\n', 'Run:\n    ~~~sh\n  make it\n    ~~~\n')
        for text, less in [(field, '- Failure: It fails.'), (above, '~~~suggestion'), (code, '  make it')]:
            lines = text.split('\n')
            fence = next(i for i, one in enumerate(lines) if '~~~sh' in one)
            for args in [(), ('A1', 'fix', 'Done.')]:
                done, written = run(text, *args)
                self.assertIn(f'set-fields: line {lines.index(less) + 1} is indented less than the code fence '
                              f'"{lines[fence]}" of line {fence + 1}, so close the fence above it, '
                              'or indent it, but only when it belongs to the code;', done.stderr)
                self.assertEqual(written, text)
        # In an edit's text, by the lines of the text
        for code, line, fence in [('  ~~~sh\nmake\n  ~~~', 2, 1), ('Run:\n  ~~~sh\n make\n  ~~~', 3, 2)]:
            done, written = run(PLAIN, 'A1', 'fix', code)
            self.assertIn(f'set-fields: A1: in the text of its Fix field, line {line} is indented less than '
                          f'the code fence "  ~~~sh" of line {fence}, so', done.stderr)
            self.assertEqual(written, PLAIN)

    def test_a_text_that_leaves_a_fence_open_fails_the_call(self):
        # As a fence below it would close it, so that what stands between them reads as its code,
        # and what stood in that fence no longer does
        comment = PLAIN + '\n### A5. a.md:4\n- Status: open\n'
        label = f'{comment}~~~\n- Declined: Keep\n  ~~~\nPlease change this.\n'
        suggestion = f'{comment}\n  ~~~suggestion\n  x\n  ~~~\n'
        between = PLAIN.replace('- Failure: It fails.\n', '\n~~~\nmake\n~~~\n- Failure: It fails.\n')
        for text, id in [(label, 'A5'), (suggestion, 'A5'), (between, 'A1')]:
            done, written = run(text, id, 'progress', 'Built:\n~~~sh\nmake -k\n~~~',
                                id, 'declined', 'Done:\n~~~sh\nmake')
            self.assertIn(f'set-fields: {id}: in the text of its Declined field, '
                          'the code fence "~~~sh" of line 2, or one above it, never closes;', done.stderr)
            self.assertEqual(written, text)

    def test_a_text_that_opens_with_a_fence_starts_below_its_label(self):
        comment = run(PLAIN + '\n### A5. a.md:4\n- Status: open\n\n  ~~~suggestion\n  x\n  ~~~\n')[1]
        for mark, indent in itertools.product(('~~~', '```'), ('', '  ', '\t')):
            code = f'{indent}{mark}sh\n{indent}make\n{indent}{mark}'
            done, once = run(comment, 'A5', 'fix', code)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue(once.endswith(
                '- Status: open\n- Fix:\n  {}\n\n  ~~~suggestion\n  x\n  ~~~\n'.format(
                    code.replace('\n', '\n  '))), once[-120:])
            done, text = run(once, 'A5', 'fix', '')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(text, comment)
        # But one whose first line opens no fence, as it has a backtick after the mark,
        # stays beside it
        for line in ('```x``` is inline.', '```sh `make`', '```` x `'):
            done, text = run(REVIEW, 'A1', 'fix', line)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn(f'- Fix: {line}\n', text)

    def test_a_long_run_of_backticks_is_read_at_once(self):
        # Where a pattern that looks ahead from each of them takes minutes
        long = '`' * 200000
        done, text = run(REVIEW, 'A1', 'fix', 'Done.', 'A1', 'status', 'fixed', seconds=20)
        self.assertEqual(done.returncode, 0, done.stderr)
        done, long_text = run(REVIEW.replace('Text of A1.', f'Text of A1:\n  {long} inline {long}'),
                              'A1', 'fix', 'Done.', 'A1', 'status', 'fixed', seconds=20)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(long_text.replace(f':\n  {long} inline {long}', '.'), text)

    def test_a_new_field_right_under_a_heading_leaves_what_stands_there_as_it_is(self):
        # An indented comment or suggestion, which would go with the field
        for own in ['  ~~~suggestion\n  keep()\n  ~~~\n', '\t~~~suggestion\n\tkeep()\n\t~~~\n',
                    '  Keep this.\n', '\tKeep this.\n']:
            bare = f'{PLAIN}\n### A5. a.md:4\n{own}'
            for args in [('A5', 'status', 'open'), ('A5', 'fix', 'Run:\n~~~\nmake\n~~~', 'A5', 'status', 'open')]:
                done, once = run(bare, *args)
                self.assertEqual(done.returncode, 0, done.stderr)
                done, text = run(once, 'A5', 'status', 'posted', 'A5', 'fix', '')
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertTrue(text.endswith(f'### A5. a.md:4\n- Status: posted\n\n{own}'), text[-120:])
        # A line of blanks, which parts them already
        for line in ['', '   ', '\t']:
            comment = f'{REVIEW}\n### A5. a.md:4\n- Status: open\n{line}\nKeep this.\n'
            _, before = run(comment)
            done, text = run(before, 'A5', 'fix', 'Done.', 'A5', 'fix', '')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(text, before)
        # Fields below an empty line, which would read as a comment's own lines
        apart = PLAIN.replace('### A1. First\n- Status: open\n', '### A1. First\n\n')
        done, text = run(apart, 'A1', 'status', 'open', 'A1', 'fix', 'Done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('### A1. First\n\n- Status: open\n- Category: correctness\n', text)
        self.assertTrue(finding(text, 'A1').endswith('- Failure: It fails.\n- Fix: Done.\n'))
        bare = f'{PLAIN}\n### A5. a.md:4\n\n- Fix: Done.\n'
        done, text = run(bare, 'A5', 'accepted', 'Nothing to do.', 'A5', 'status', 'accepted', 'A5', 'fix', 'Gone.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(text.endswith(
            '### A5. a.md:4\n\n- Status: accepted\n- Accepted: Nothing to do.\n- Fix: Gone.\n'), text[-120:])

    def test_a_line_of_other_blanks_ends_the_search_for_the_first_field(self):
        # As the plugin finds no field below it
        for line in ['\x1c', '\x85', '\xa0', '\u2028']:
            bare = f'{PLAIN}\n### A5. a.md:4\n{line}\n- Fix: Done.\n'
            done, text = run(bare, 'A5', 'status', 'open')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue(text.endswith(f'### A5. a.md:4\n- Status: open\n{line}\n- Fix: Done.\n'), text[-60:])
        # While a line of blanks alone, in any mix, does not
        for blanks in ['\t', '\r', ' \t\r']:
            done, text = run(f'{PLAIN}\n### A5. a.md:4\n{blanks}\n- Status: open\n', 'A5', 'status', 'fixed')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue(text.endswith(f'### A5. a.md:4\n{blanks}\n- Status: fixed\n'), text[-60:])
        # But a finding whose fields are all below such a line gets no second copy of them
        for line in ['\x1c', '\x85', '\xa0', 'Text', '  Text', ' \xa0', '\t\xa0\t']:
            hidden = PLAIN.replace('### A1. First\n', f'### A1. First\n{line}\n')
            for args in [(), ('A1', 'progress', 'Halved.'), ('B2', 'status', 'fixed')]:
                done, text = run(hidden, *args)
                self.assertIn('set-fields: A1 has no Status field in the run of fields under its heading;', done.stderr)
                self.assertEqual(text, hidden)
            done, text = run(hidden, 'A1', 'status', 'fixed', 'A1', 'fix', 'Gone.')
            self.assertIn(
                f'set-fields: A1: the line {json.dumps(line)} ends its fields above "- Status: open"', done.stderr)
            self.assertEqual(text, hidden)
        # One with no field at all gets its first
        done, text = run(f'{PLAIN}\n### A5. Fifth\nText\n', 'A5', 'status', 'open')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(text.endswith('### A5. Fifth\n- Status: open\nText\n'), text[-60:])

    def test_an_indented_fence_below_an_empty_line_belongs_to_no_field(self):
        # A suggestion in a comment for an MR, indented as the script's message asks
        comment = REVIEW + ('\n### A5. a.md:4\n- Status: open\n\n'
                            '  ~~~suggestion\n  ### 2. Change\n  ~~~\n')
        done, text = run(comment, 'A5', 'status', 'posted')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(text.endswith(
            '- Status: posted\n\n  ~~~suggestion\n  ### 2. Change\n  ~~~\n'))

    def test_a_long_number_is_not_split(self):
        long = REVIEW.replace('C3', f'C{"3" * 101}')
        done, text = run(long)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn(f'\nFixed:\nC{"3" * 101}\n\n## Findings', text)
        self.assertEqual(run(text)[1], text)

    def test_two_findings_with_one_id_fail_the_call(self):
        twice = REVIEW + '\n### A1. Again\n- Status: fixed\n- Path: d.py:4\n'
        for args in [(), ('A1', 'status', 'fixed'), ('B2', 'status', 'fixed')]:
            done, text = run(twice, *args)
            self.assertIn('set-fields: two findings have the ID A1;', done.stderr)
            self.assertEqual(text, twice)

    def test_a_fence_ends_only_where_it_closes(self):
        # A fence closes only at a line of its own character with nothing after its mark,
        # at any indent of spaces and tabs alone, as the plugin reads it,
        # and one of tildes opens whatever its info string holds,
        # so that it holds a heading that names no finding, which would fail the call outside it
        for shape in ['```\n~~~\n### Quoted\n~~~\n```\n',
                      '```\n\x1c```\n### Quoted\n```\n',
                      '~~~ `md`\n```\n### Quoted\n~~~\n',
                      '```\n```sh\n### Quoted\n```\n',
                      '```\n### Quoted\n`````\n',
                      '  ```sh\n  make\n```\n',
                      '  ```sh\n  one\n\n  two\n  ```\n',
                      # With only spaces, tabs and carriage returns for blanks
                      *[f'```\n### Quoted\n```{c}\n' for c in (' ', '\t', '\r\r')],
                      *[f'  ```sh\n  one\n{c}\n  ```\n```\n### Quoted\n```\n' for c in (' ', '\t', '\r\r')],
                      *[f'```\n```{c}\n### Quoted\n```\n' for c in '\x1c\x1f\x85']]:
            done, text = run(
                REVIEW.replace('- Fix: Change it.\n', f'{shape}- Fix: Change it.\n'),
                'A1', 'status', 'fixed')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn(f'{shape}- Fix: Change it.\n', text)
        # A line that holds other blanks alone, or is indented by them, is indented less
        for line in ['\x1c', '\x1c\x1cy', '\xa0\xa0y']:
            shape = f'  ```sh\n  one\n{line}\n  ```\n'
            done, text = run(REVIEW.replace('- Fix: Change it.\n', f'{shape}- Fix: Change it.\n'))
            self.assertIn('is indented less than the code fence "  ```sh" of line', done.stderr)
        # An indented fence holds its empty lines, which go with its field
        done, text = run(REVIEW.replace('- Path: a.py:1\n', (
            '- Path: a.py:1\n- Declined: Nothing calls it:\n  ```sh\n  grep -r it\n\n'
            '  grep -r them\n  ```\n')), 'A1', 'declined', '')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(text, REVIEW)

    def test_a_field_set_again_replaces_its_lines(self):
        done, text = run(REVIEW, 'B2', 'fix', 'Changed in def456:\nboth places.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: Changed in def456:\n  both places.\n', text)
        self.assertNotIn('Change it too', text)
        self.assertIn('### Quoted\n- Status: open\n', text)
        # Fenced code that a tab indents and that holds an empty line goes whole
        listed = REVIEW.replace('- Fix: Changed in abc123.\n',
                                '- Fix: Run:\n\t~~~\n\tmake\n\n\tmake check\n\t~~~\n')
        self.assertNotEqual(listed, REVIEW)
        done, text = run(listed, 'C3', 'fix', 'Done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(text, run(REVIEW, 'C3', 'fix', 'Done.')[1])
        # The last field of a file with no line break at its end, which it keeps
        done, text = run(REVIEW.rstrip('\n'), 'C3', 'fix', 'Done.')
        self.assertTrue(text.endswith('- Details: Text of C3.\n- Fix: Done.'))
        # The first of two fields of one label, as the status lines read the first status
        done, text = run(REVIEW + '- Status: open\n', 'C3', 'status', 'declined')
        self.assertIn('### C3. Third\n- Status: declined\n', text)

    def test_an_empty_text_takes_a_field_out_and_a_new_one_moves_it(self):
        moved = REVIEW.replace(
            '- Fix: Change it.\n', '- Fix: Change it.\n- Declined: Not worth it,\n  as said.\n')
        done, text = run(moved, 'A1', 'declined', '', 'A1', 'declined', 'Not worth it,\nas said.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Path: a.py:1\n- Declined: Not worth it,\n  as said.\n- Details:', text)
        self.assertTrue(finding(text, 'A1').endswith('- Fix: Change it.\n'))
        # A field out of its place leaves a new one where it belongs
        done, text = run(moved, 'A1', 'progress', 'Half done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Path: a.py:1\n- Progress: Half done.\n- Details:', text)

    def test_a_finding_numbered_without_a_letter_counts_and_another_heading_fails(self):
        bare = REVIEW.replace('A1', '1').replace('B2', '2').replace('C3', '3') + ''.join(
            f'\n### {n}. More\n- Status: open\n- Path: d.py:{n}\n' for n in range(4, 34))
        done, text = run(bare, '1', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('Open: 2, 4, 5,', text)
        self.assertIn('\n\nFixed: 1, 3\n', text)
        # Its numbers continue a status line too
        self.assertEqual(run(text)[1], text)
        # But a colon after the number, or a digit that the plugin takes for none, fails the call
        for heading in ['### B2: Second', '### B\u0662. Second']:
            done, _ = run(REVIEW.replace('### B2. Second', heading), 'A1', 'status', 'fixed')
            self.assertIn('names no finding', done.stderr)

    def test_a_comment_for_an_mr_gets_its_fields_above_the_comment(self):
        comments = REVIEW + (
            '\n### A5. pkg/store/query.py:42\n- Status: posted\n\nCould we batch these?\n'
            '- Before: one query per row\n')
        # In the order a finding with a Path field has them, whatever the call's
        for edits in [('declined', 'The user keeps it.', 'A5', 'disputed', 'It is slow.'),
                      ('disputed', 'It is slow.', 'A5', 'declined', 'The user keeps it.')]:
            done, text = run(comments, 'A5', 'status', 'disputed', 'A5', *edits)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('- Status: disputed\n- Declined: The user keeps it.\n'
                          '- Disputed: It is slow.\n\nCould we batch these?\n'
                          '- Before: one query per row\n', text)
        # A field that it has gives way to the new one, and goes on an empty text
        disputed = text
        done, text = run(disputed, 'A5', 'disputed', 'It takes a minute.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(text, disputed.replace('It is slow.', 'It takes a minute.'))
        done, text = run(disputed, 'A5', 'disputed', '')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(text, disputed.replace('- Disputed: It is slow.\n', ''))
        # Also after empty lines under its heading, spaces alone among them, as the plugin reads it
        for under in [':42\n', ':42\n\n  \n']:
            done, text = run(comments.replace(':42\n', under),
                             'A5', 'status', 'fixed', 'A5', 'fix', 'Batched in abc123.')
            self.assertIn(f'{under}- Status: fixed\n- Fix: Batched in abc123.\n\nCould we', text)
        # A comment with no field above it gets them right under its heading,
        # its own `- Before:` line taken for no field, and with no Status field yet,
        # its outcome fields go right after the heading
        bare = REVIEW + (
            '\n### A6. pkg/store/cache.py:17\n\nCould we key the cache by the store too?\n'
            '- Before: the key is the user ID alone\n')
        done, text = run(bare, 'A6', 'fix', 'Key it by both.', 'A6', 'progress', 'Half done.',
                         'A6', 'status', 'open')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('### A6. pkg/store/cache.py:17\n- Status: open\n- Progress: Half done.\n'
                      '- Fix: Key it by both.\n\nCould we key', text)

    def test_a_comments_own_lines_that_look_like_fields_are_none(self):
        # A `- Path:` line in it makes it no finding of its own layout, so its suggestion stays
        comment = REVIEW + (
            '\n### A5. lib/a.ts:1\n- Status: open\n```suggestion\nrows = all()\n```\nThis moves it:\n'
            '- Path: where it went\n')
        done, text = run(comment, 'A5', 'status', 'posted')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Status: posted\n```suggestion\nrows = all()\n```\nThis moves it:\n- Path: where', text)
        # And a `- Status:` line in it is not its status
        bare = REVIEW + '\n### A5. lib/a.ts:1\n\nThe log says:\n- Status: fixed\n'
        done, text = run(bare)
        self.assertIn('set-fields: A5 has no Status field in the run of fields under its heading;', done.stderr)
        self.assertEqual(text, bare)
        # Nor do lines that read as fields count below an empty line, whatever the anchor
        own = '\n- Path: what it is\n- Category: fruit\n- Severity: low\n- Move this\n~~~suggestion\nkeep()\n~~~\n'
        for anchor in ['a.md:4', '`a.md:4`', 'docs/Some Page.md:4', 'a`b.md:4']:
            done, text = run(f'{PLAIN}\n### A5. {anchor}\n- Status: open\n{own}',
                             'A5', 'status', 'fixed', 'A5', 'fix', 'Gone.', 'A5', 'progress', 'Halved.')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue(text.endswith(
                f'### A5. {anchor}\n- Status: fixed\n- Progress: Halved.\n- Fix: Gone.\n{own}'), text[-160:])
        # Nor do those below a line that is no field, right under its fields too
        starts = ['', '\n', '- Status: open\n', '- Status: open\n\n', '- Fix: Done.\n']
        orders = itertools.permutations(['A5 status fixed', 'A5 fix Gone.', 'A5 progress Halved.'])
        for second, above, edits in itertools.product(['Move it down', 'Path: here'], starts, orders):
            own = f'- Rename: say what it holds\n- {second}\n- Category: fruit\n- Severity: low\n'
            done, text = run(f'{PLAIN}\n### A5. a.md:4\n{above}{own}', *' '.join(edits).split())
            self.assertEqual(done.returncode, 0, done.stderr)
            done, text = run(text, 'A5', 'fix', 'Kept.')
            self.assertEqual(done.returncode, 0, done.stderr)
            block = text.split('### A5. a.md:4\n')[1]
            self.assertTrue(block.endswith(own), block)
            self.assertEqual([line for line in block[:-len(own)].split('\n') if line],
                             ['- Status: fixed', '- Progress: Halved.', '- Fix: Kept.'], block)

    def test_an_edit_fails_that_would_double_a_field_below_the_run(self):
        # As it may be the finding's own, cut off from its other fields, or a line that quotes one
        quoted = '- Status: posted\n- Fix: keep this text\n~~~suggestion\nkeep()\n~~~\n'
        for cut in ['', 'Text', '\xa0', '\x85', '\x1c', '- Rename: it', '~~~\nmake\n~~~']:
            for above in ['- Status: open\n', '- Status: open\n- Fix: Done.\n']:
                review = f'{PLAIN}\n### A5. a.md:4\n{above}{cut}\n{quoted}'
                named = f'the line {json.dumps(cut.split(chr(10))[0])}' if cut else 'an empty line'
                lone = '- Fix' not in above
                for args in [('fix', 'Gone.'), ('fix', '')]:
                    done, text = run(review, 'A5', 'status', 'fixed', 'A5', *args)
                    if lone or not args[1]:
                        self.assertIn(f'set-fields: A5: {named} ends its fields above '
                                      '"- Fix: keep this text", so move that field up to them, '
                                      'or when it is none, indent it under a line of text '
                                      'that is not indented;', done.stderr)
                        self.assertEqual(text, review)
                    else:
                        self.assertEqual(done.returncode, 0, done.stderr)
                        self.assertTrue(text.endswith(
                            f'- Status: fixed\n- Fix: Gone.\n{cut}\n{quoted}'), text[-160:])
            # And so for a status below the run, with a heading that ends in an anchor or not
            for heading in ['A5. Crash at a.md:4', 'A5. Fifth']:
                hidden = f'{PLAIN}\n### {heading}\n- Category: docs\n- Severity: minor\n- Path: a.md:4\n{cut}\n{quoted}'
                done, text = run(hidden)
                self.assertIn('set-fields: A5 has no Status field in the run of fields under its heading;', done.stderr)
                done, text = run(hidden, 'A5', 'status', 'fixed')
                self.assertIn(f'set-fields: A5: {named} ends its fields above "- Status: posted"', done.stderr)
                self.assertEqual(text, hidden)

    def test_the_run_of_fields_goes_on_below_a_table_in_a_field(self):
        table = '\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n\n'
        for field in ['- Details: Text of A1.\n', '- Failure: It fails.\n', '- Path: a.py:1\n- Progress: Half.\n']:
            tabled = PLAIN.replace(field.split('- Progress')[0], field[:-1] + table)
            self.assertNotEqual(tabled, PLAIN)
            # And to every field after it, also once the one right below it is gone
            more = tabled.replace('- Fix: Change it.\n', '- Fix: Change it.\n- Progress: Old.\n- Round: 3\n')
            if 'Progress: Half' not in field:
                done, text = run(more, 'A1', 'fix', '', 'A1', 'progress', 'New.')
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(text, more.replace('- Fix: Change it.\n', '').replace('Old.', 'New.'))
            # Also with no Path field above that table
            for review in (tabled, *([] if 'Progress' in field else [tabled.replace('- Path: a.py:1\n', '', 1)])):
                done, text = run(review, 'A1', 'status', 'fixed', 'A1', 'fix', 'Done.')
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(finding(text, 'A1'), finding(review, 'A1').replace(
                    'Status: open', 'Status: fixed').replace('Change it.', 'Done.'))
        # But not below an empty line with no such text above it, nor in a comment for an MR
        comment = f'{PLAIN}\n### A5. a.md:4\n- Status: open\n- Round: 2\n\n  Move this\n- Fix: Quoted.\n'
        for label in ['Fix', 'Progress']:
            quoting = PLAIN.replace('- Fix: Change it.\n', f'\n- {label}: Quoted.\n  ~~~\n  keep()\n  ~~~\n')
            for review, id, what in [(quoting, 'A1', 'an empty line'),
                                     (comment.replace('Fix', label), 'A5', 'the line "  Move this"')]:
                done, text = run(review, id, label, 'Done.')
                self.assertIn(f'set-fields: {id}: {what} ends its fields above "- {label}: Quoted."', done.stderr)
                self.assertEqual(text, review)
        # So a quoted status is none either, also below another quoted field
        bare = PLAIN.replace('- Status: open\n', '', 1).replace('- Fix: Change it.\n', '\n- Fix: x\n- Status: fixed\n')
        done, text = run(bare)
        self.assertIn('set-fields: A1 has no Status field in the run of fields under its heading;', done.stderr)
        self.assertEqual(text, bare)

    def test_a_summary_that_ends_in_an_anchor_makes_no_comment(self):
        anchored = PLAIN.replace('A1. First', 'A1. Crash at a.py:1')
        for lacks in ['', '- Category: correctness\n', '- Severity: minor\n',
                      '- Category: correctness\n- Severity: minor\n']:
            less = anchored.replace(lacks, '', 1)
            done, text = run(less, 'A1', 'status', 'open', 'A1', 'fix', 'Gone.')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(text, less.replace('Change it.', 'Gone.'))

    def test_a_comments_round_and_marks_are_its_fields(self):
        own = '\nMove this\n'
        for label, order in itertools.product(['Round', 'Judgment call', 'Confidence'], [(0, 1), (1, 0)]):
            two = [f'- {label}: x\n', '- Status: open\n']
            above = two[order[0]] + two[order[1]] + '- Fix: Old.\n'
            done, text = run(f'{PLAIN}\n### A5. a.md:4\n{above}{own}', 'A5', 'status', 'fixed', 'A5', 'fix', 'New.')
            self.assertEqual(done.returncode, 0, done.stderr)
            changed = above.replace('open', 'fixed').replace('Old', 'New')
            self.assertTrue(text.endswith(f'### A5. a.md:4\n{changed}{own}'), text[-120:])

    def test_an_edit_leaves_a_comment_below_its_only_field_as_it_is(self):
        # Also with a bare number, as the review-human skill gives it, and in a CRLF file
        own = '\nMove this\n- Status: quoted\n- Rename: it\n'
        for heading, end in itertools.product(['A5. a.md:4', '5. pkg/store/query.py:42', '5. The whole MR'],
                                              ['\n', '\r\n']):
            review = f'{PLAIN}\n### {heading}\n- Status: open\n{own}'.replace('\n', end)
            id = heading.split('.')[0]
            done, text = run(review, id, 'status', 'fixed', id, 'fix', 'Done.')
            self.assertEqual(done.returncode, 0, done.stderr)
            edited = f'### {heading}\n- Status: fixed\n- Fix: Done.\n{own}'.replace('\n', end)
            self.assertTrue(text.endswith(edited), text[-120:])

    def test_a_comment_that_has_a_list_and_no_field_gets_its_status(self):
        own = 'Please split it:\n- First: the plugin\n- Second: the docs\n'
        done, text = run(f'{PLAIN}\n### A5. The whole MR\n{own}', 'A5', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(text.endswith(f'### A5. The whole MR\n- Status: fixed\n{own}'), text[-120:])

    def test_a_comment_keeps_its_first_line_when_its_only_field_goes(self):
        # As that line would be the first below the heading, and read as the comment's own field
        own = '\n- Path: quotation only\n- Move this\n'
        comment = f'{PLAIN}\n### A5. a.md:4\n- Progress: last\n{own}'
        done, text = run(comment, 'A5', 'progress', '', 'A5', 'status', 'fixed', 'A5', 'fix', 'Replaced.')
        self.assertIn('set-fields: A5: "- Path: quotation only" would read as a field of it then,', done.stderr)
        self.assertEqual(text, comment)
        done, text = run(comment, 'A5', 'status', 'fixed', 'A5', 'progress', '', 'A5', 'fix', 'Replaced.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(text.endswith(f'### A5. a.md:4\n- Status: fixed\n- Fix: Replaced.\n{own}'), text[-120:])

    def test_the_status_lines_are_rebuilt_where_they_were_keeping_the_notes(self):
        notes = REVIEW.replace(
            'Open: A1, B2\n\nFixed: C3\n',
            '#4 tracks B2.\n\nOpen: A1, B2\nB2 waits on the user.\n'
            'Note: B2 stays Open: the user decides.\n  \nFixed: C3\n2025-2026\n  \n'
            'Open: issues that wait for feedback.\n\nOpen: waiting for 2 approvals.\n\n'
            'Open: 2-factor login still pending\n\nOpen: 3, or more, to come\n\n'
            'Open: 1, 2nd pass pending\nOpen: 1, 2-factor login\nOpen: 1, 20% done\n\n'
            'Open: 1,\n2-factor login\n\nOpen: 1,\nor more, to come\n\nOpen: 1, Fixed: check later\n\n'
            'Accepted:\n- B2, if the user agrees.\n\nOpen: A1,\nB2\n(B2 waits on the user.),\n\n'
            'Fixed: C3\n- B2, C3\n\nFixed: A1 (round 1), B2\n')
        done, text = run(notes, 'A1', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('## Status\n\nNothing to post.\n\n#4 tracks B2.\n'
                      '\nOpen: B2\n\nFixed: A1, C3\n\nB2 waits on the user.\n'
                      'Note: B2 stays Open: the user decides.\n\n2025-2026\n'
                      '\nOpen: issues that wait for feedback.\n\nOpen: waiting for 2 approvals.\n'
                      '\nOpen: 2-factor login still pending\n\nOpen: 3, or more, to come\n'
                      '\nOpen: 1, 2nd pass pending\nOpen: 1, 2-factor login\nOpen: 1, 20% done\n'
                      '\nOpen: 1,\n2-factor login\n\nOpen: 1,\nor more, to come\n'
                      '\nOpen: 1, Fixed: check later\n'
                      '\nAccepted:\n- B2, if the user agrees.\n\n(B2 waits on the user.),\n'
                      '\n- B2, C3\n\nFixed: A1 (round 1), B2\n\n## Findings', text)
        # A section with no status lines gets them after its notes
        self.assertEqual(run(REVIEW.replace('Open: A1, B2\n\nFixed: C3\n', ''))[1], REVIEW)
        # Two notes with a status line between them never make one, so a second run keeps them too
        once = run(REVIEW.replace('Fixed: C3\n', 'Question:\nFixed: C3\nB2\n'))[1]
        self.assertIn('\nQuestion:\n\nB2\n', once)
        self.assertEqual(run(once)[1], once)

    def test_a_text_keeps_its_lines_but_none_that_would_end_the_field(self):
        done, text = run(
            REVIEW, 'A1', 'fix', 'Done.\n', 'A1', 'progress', '\n- Done: this\n- Left: that')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn(
            '- Path: a.py:1\n- Progress:\n  - Done: this\n  - Left: that\n- Details:', text)
        self.assertIn('- Fix: Done.\n\n### B2.', text)
        done, text = run(REVIEW, 'A1', 'fix', 'Moved a → b.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: Moved a → b.\n', text)
        # Also a line of blanks, as an empty line of a diff's context
        done, text = run(REVIEW, 'A1', 'fix', 'Do:\n```diff\n \n-a\n\n```')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: Do:\n  ```diff\n   \n  -a\n\n  ```\n', text)
        # With no Path, Details or Failure field above it, a field goes on below no empty line
        early = PLAIN.replace('- Path: a.py:1\n', '- Fix: Old.\n- Path: a.py:1\n').replace('- Fix: Change it.\n', '')
        for review, value in [(early, 'Done:\n\n| a |'), (early, 'Done:\n  \n| a |'), (PLAIN, 'Done.\n\n  ')]:
            done, text = run(review, 'A1', 'fix', value)
            self.assertIn('set-fields: A1: the fix text holds an empty line, which would end the field;', done.stderr)
            self.assertEqual(text, review)

    def test_a_text_with_a_table_or_code_is_written_as_the_field_reads(self):
        for value in ['Half:\n\n| a |\n|---|\n\nThe rest is left.', 'Half:\n~~~\na\n\n- Fix: b\n~~~', '~~~\n\n~~~']:
            lines = value.split('\n')
            shown = '- Progress:' + (f' {lines.pop(0)}' if value[0] != '~' else '') + '\n'
            shown += ''.join(f'  {line}\n' if line else '\n' for line in lines)
            done, text = run(PLAIN, 'A1', 'progress', value)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(text, PLAIN.replace('- Details: Text of A1.\n', f'{shown}- Details: Text of A1.\n'))
            # And every other edit finds it as one field
            done, text = run(text, 'A1', 'progress', value, 'A1', 'fix', 'Done.', 'A1', 'progress', '')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(text, PLAIN.replace('Change it.', 'Done.'))

    def test_an_edit_fails_that_would_make_a_field_of_a_quoted_one(self):
        # As the field that parts it from a table goes, or gets a text with one
        table = '\n  | a |\n'
        for quoted in ['- Fix: Quoted.', '- Round: 999', '- Status: fixed']:
            below = f'\n{quoted}\n  ~~~\n  keep()\n  ~~~\n'
            tabled = PLAIN.replace('- Failure: It fails.\n- Fix: Change it.\n', f'{table}- Progress: Old.\n{below}')
            last = PLAIN.replace('- Fix: Change it.\n', f'- Progress: Old.\n{below}')
            for review, value in [(tabled, ''), (last, 'New:\n' + table)]:
                done, text = run(review, 'A1', 'progress', value)
                self.assertIn(f'set-fields: A1: "{quoted}" would read as a field of it then, so indent '
                              'that line under a line of text that is not indented;', done.stderr)
                self.assertEqual(text, review)
                # Which keeps it whatever becomes of the fields
                apart = '\nAs in:\n' + ''.join(f'  {line}\n' for line in below[1:-1].split('\n'))
                done, text = run(review.replace(below, apart), 'A1', 'progress', value, 'A1', 'fix', 'x', 'A1', 'fix', '')
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertIn(apart, text)

    def test_a_field_runs_over_its_indented_lines_right_under_it(self):
        shapes = REVIEW.replace(
            '- Fix: Change it.\n',
            '- Fix: Change it,\n\tin two places.\nLazy line.\n  Not of it.\n\n  Nor this.\n')
        done, text = run(shapes, 'A1', 'fix', 'New.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: New.\nLazy line.\n  Not of it.\n\n  Nor this.\n', text)

    def test_a_findings_field_runs_over_the_lines_indented_below_an_empty_line(self):
        # A line of blanks alone counts as empty
        for empty, block in itertools.product(['', '  ', '\t'], [
                '  | a |\n  |---|\n  | 1 |\n', '  Text.\n\n\n\tMore.\n', '  ~~~\n\n  - Fix: x\n  ~~~\n']):
            long = f'- Fix: Change it.\n{empty}\n{block}'
            for below in ['', '\nText\n']:
                review = PLAIN.replace('- Fix: Change it.\n', long + below)
                done, text = run(review, 'A1', 'fix', 'New.')
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(text, review.replace(long, '- Fix: New.\n'))
            # The empty lines that part it from the next field go with it, so that none is cut off
            long = f'- Progress: Half.\n{empty}\n{block}{empty}\n'
            review = PLAIN.replace('- Path: a.py:1\n', f'- Path: a.py:1\n{long}')
            for value, new in [('New.', '- Progress: New.\n'), ('', '')]:
                done, text = run(review, 'A1', 'progress', value)
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(text, review.replace(long, new))
            # A new field goes below it,
            # also with no field above it but one that makes it no comment
            for only in ['Path', 'Details', 'Failure']:
                fields = f'- Status: open\n- {only}: As below:\n{empty}\n{block}'
                review = PLAIN.replace(A1, f'### A1. First\n{fields}')
                done, text = run(review, 'A1', 'fix', 'New.')
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(text, review.replace(fields, f'{fields}- Fix: New.\n'))

    def test_an_empty_line_with_no_line_indented_below_it_ends_the_fields(self):
        # Also once an earlier field went on below one
        review = PLAIN.replace(
            '- Failure: It fails.\n', '\n  | a |\n\n- Failure: It fails.\n\n')
        done, text = run(review, 'A1', 'fix', 'New.')
        self.assertIn('A1: an empty line ends its fields above "- Fix: Change it."', done.stderr)
        self.assertEqual(text, review)

    def test_an_empty_line_in_a_fields_fenced_code_ends_nothing(self):
        # Not even in a field above the Path
        long = '- Progress: Half:\n  ~~~\n\n  - Fix: x\n  ~~~\n'
        review = PLAIN.replace('- Path: a.py:1\n', f'{long}- Path: a.py:1\n')
        done, text = run(review, 'A1', 'progress', '')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(text, PLAIN)

    def test_older_layouts_and_other_fences_and_headings(self):
        older = REVIEW.replace('- Status: fixed\n', '- Status: Fixed\n').replace(
            '- Details: Text of A1.\n',
            '- Details: Text of A1:\n~~~\n### Quoted\n~~~\n').replace(
            '- Fix: Changed in abc123.\n', '')
        # A heading of any level above a finding's ends it
        for notes in ['## Notes', '# Notes']:
            done, text = run(f'{older}\n{notes}\n\n- Kept: a note.\n', 'C3', 'fix', 'Done.')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('Fixed: C3\n', text)
            self.assertIn(f'- Details: Text of C3.\n- Fix: Done.\n\n{notes}', text)

    def test_a_failed_edit_leaves_the_file_unchanged(self):
        for args in [('A1', 'status', 'fixed', 'A7', 'status', 'fixed'),
                     ('A1', 'status', 'done', 'A1', 'status', 'fixed'),
                     ('A1', 'reason', 'x'),
                     ('A1', 'fix', b'Bytes not of UTF-8: \xff'),
                     ('A1', 'status', '')]:
            done, text = run(REVIEW, *args)
            self.assertNotEqual(done.returncode, 0, args)
            self.assertIn('unchanged', done.stderr)
            self.assertEqual(text, REVIEW)
        self.assertIn('a status cannot be taken out', done.stderr)
        for broken, message in [
                (REVIEW.replace('- Status: open\n- Category: style', '- Category: style'),
                 'no Status'),
                (REVIEW.replace('- Status: fixed', '- Status: dropped'),
                 'C3 has the status "dropped", which the review-file skill lacks'),
                (REVIEW.replace('- Status: fixed', '- Status: \t'),
                 'C3 has an empty `- Status:` field'),
                (REVIEW.replace('- Status: fixed', '- Status: \u00a0'),
                 r'C3 has the status "\u00a0", which'),
                # A status that begins or ends in a blank other than a space, a tab or `\r`,
                # which names no status of the skill's, as for the plugin
                *[(REVIEW.replace('- Status: fixed', f'- Status: fixed{blank}'),
                   f'C3 has the status "fixed{shown}", which')
                  for blank, shown in [('\x1c', r'\u001c'), ('\x85', r'\u0085'),
                                       ('\u00a0', r'\u00a0'), ('\ufeff', r'\ufeff')]],
                *[(REVIEW.replace('- Status: fixed', f'- Status: {blank}fixed'),
                   f'C3 has the status "{shown}fixed", which')
                  for blank, shown in [('\u00a0', r'\u00a0'), ('\ufeff', r'\ufeff')]],
                (REVIEW.replace('## Status', '```\n## Status\n```'), 'no "Status" section')]:
            done, text = run(broken, 'A1', 'status', 'fixed')
            self.assertIn(message, done.stderr)
            self.assertEqual(text, broken)
        # As does a call with a text missing
        done, text = run(REVIEW, 'A1', 'status')
        self.assertIn('Usage', done.stderr)
        self.assertEqual(text, REVIEW)
        # And a read or a write that fails: of no file, of a file not in UTF-8,
        # of the new text in a folder it cannot write to,
        # and of its move over the review file, which leave no file beside it
        fails_to_move = ('import os, runpy, sys\n'
                         'def replace(*args): raise OSError("the move failed")\n'
                         'os.replace, sys.argv = replace, sys.argv[1:]\n'
                         'runpy.run_path(sys.argv[0], run_name="__main__")\n')
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'a.review')
            for content, locked, script in [
                    (None, False, [SCRIPT]),
                    (b'# Caf\xe9\n', False, [SCRIPT]),
                    (REVIEW.encode(), True, [SCRIPT]),
                    (REVIEW.encode(), False, ['-c', fails_to_move, SCRIPT])]:
                if content is not None:
                    with open(path, 'wb') as file:
                        file.write(content)
                if locked:
                    os.chmod(folder, 0o500)
                try:
                    done = subprocess.run(
                        [sys.executable, *script, path, 'A1', 'status', 'fixed'],
                        capture_output=True, text=True)
                finally:
                    os.chmod(folder, 0o700)
                self.assertTrue(done.stderr.startswith('set-fields: '), done.stderr)
                self.assertTrue(done.stderr.endswith(f'; {path} is unchanged\n'), done.stderr)
                if content is not None:
                    with open(path, 'rb') as file:
                        self.assertEqual(file.read(), content)
                    self.assertEqual(os.listdir(folder), ['a.review'])

    def test_a_suggestion_block_that_opens_a_comment_stays(self):
        comment = REVIEW.replace('## Findings\n', (
            '## Findings\n\n### A5. pkg/store/query.py:42\n- Status: open\n'
            '```suggestion\nrows = store.query_all(ids)\n```\nOne query does for all.\n'))
        comment = comment.replace('Open: A1, B2', 'Open: A1, B2, A5')
        done, text = run(comment, 'A5', 'status', 'posted')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Status: posted\n```suggestion\nrows = store.query_all(ids)\n```\n', text)
        # An indented fence under its Status field is the field's still
        done, text = run(comment.replace('```suggestion\nrows = store.query_all(ids)\n```\n',
                                         '  ```\n  posted at 10:00\n  ```\n'),
                         'A5', 'status', 'posted')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Status: posted\nOne query', text)

    def test_a_finding_that_lacks_some_fields_has_the_others(self):
        pathless = REVIEW.replace('- Path: a.py:1\n- Details: Text of A1.\n',
                                  '- Details: Text of A1:\n  ```\n  make\n  ```\n')
        for kept in [pathless, pathless.replace('- Category: correctness\n', ''),
                     pathless.replace('- Severity: minor\n- Round: 1', '- Round: 1')]:
            done, text = run(kept, 'A1', 'fix', 'Changed.')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('  ```\n  make\n  ```\n- Failure: It fails.\n- Fix: Changed.\n', text)
            self.assertNotIn('Change it.', finding(text, 'A1'))

    def test_a_fence_in_the_status_section_fails_the_call(self):
        # As one left open there may hide the status lines or the heading below them
        line = PLAIN.split('\n').index('Nothing to post.') + 1
        code = PLAIN.replace('Nothing to post.\n', 'Nothing to post:\n```sh\n# Build it\nmake\n```\n')
        within = PLAIN.replace('Nothing to post.\n', 'Nothing to post:\n```sh\nmake\n').replace(
            'Fixed: C3\n', 'Fixed: C3\n\n```sh\nmake\n```\n')
        beyond = PLAIN.replace('Nothing to post.\n', 'Nothing to post:\n```sh\nmake\n').replace(
            '## Findings\n', '## Findings\n\n```sh\nmake\n```\n')
        indented = PLAIN.replace('Nothing to post.\n', '- Nothing to post:\n  ```\n  make\n  ```\n')
        tildes = PLAIN.replace('Nothing to post.\n', 'Nothing to post:\n~~~\nmake\n~~~\n')
        note = PLAIN.replace('Nothing to post.\n', '#### Notes\n```\nmake\n```\n')
        for text in [code, within, beyond, indented, tildes, note]:
            for args in [(), ('A1', 'status', 'fixed')]:
                done, written = run(text, *args)
                self.assertIn('set-fields: the "Status" section holds a code fence '
                              f'at line {line + 1}, so take it out;', done.stderr)
                self.assertEqual(written, text)

    def test_the_status_section_ends_at_a_heading_of_level_1_to_3(self):
        code = 'As in:\n```\nmake\n```\n\n'
        for heading in ['## Findings\n\n', f'## Notes\n\n{code}', f'# Notes\n\n{code}', '']:
            text = REVIEW.replace('## Findings\n\n', heading)
            done, written = run(text, 'A1', 'status', 'fixed')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(written, text.replace('First\n- Status: open', 'First\n- Status: fixed').replace(
                'Open: A1, B2\n\nFixed: C3', 'Open: B2\n\nFixed: A1, C3'))

    def test_line_endings_and_utf_8_stay(self):
        done, text = run(REVIEW.replace('\n', '\r\n'), 'A1', 'fix', 'Café done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertNotIn('\n', text.replace('\r\n', ''))
        self.assertIn('- Fix: Café done.\r\n', text)
        self.assertIn('Open: A1, B2\r\n', text)
        done, text = run(REVIEW.replace('Text of A1.', 'Text of A1.\rsee log'), 'A1', 'fix', 'x')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Details: Text of A1.\rsee log\n', text)
        # A file of LF lines with one CRLF line keeps each line's ending
        done, text = run(REVIEW.replace('Text of C3.\n', 'Text of C3.\r\n'),
                         'A1', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(text.count('\r\n'), 1)
        self.assertIn('- Details: Text of C3.\r\n', text)
        # A CRLF file with one LF line keeps it, and its new lines take CRLF
        crlf = REVIEW.replace('\n', '\r\n').replace('Text of C3.\r\n', 'Text of C3.\n')
        done, text = run(crlf, 'A1', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        done, expected = run(REVIEW, 'A1', 'status', 'fixed')
        expected = expected.replace('\n', '\r\n').replace('Text of C3.\r\n', 'Text of C3.\n')
        self.assertEqual(text, expected)
        # The heading and status lines that end with CRLF in an LF file count as the others do
        for lf, mixed in [('## Status\n', '## Status\r\n'),
                          ('Open: A1, B2\n', 'Open: A1,\nB2\r\n')]:
            done, text = run(REVIEW.replace(lf, mixed), 'A1', 'status', 'fixed')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('Nothing to post.\n\nOpen: B2\n\nFixed: A1, C3\n\n## Findings', text)
        # A line that the "Status" section keeps keeps its own ending
        done, text = run(REVIEW.replace('Nothing to post.\n', 'Nothing to post.\r\n'),
                         'A1', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('## Status\n\nNothing to post.\r\n\nOpen: B2\n', text)
        # A text given with CRLF takes the file's own endings
        done, text = run(REVIEW, 'A1', 'fix', 'Line one\r\nline two.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: Line one\n  line two.\n', text)
        self.assertNotIn('\r', text)
        done, text = run(REVIEW, 'A1', 'fix', 'One\r\r\ntwo.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: One\n  two.\n', text)
        self.assertNotIn('\r', text)
        done, text = run(REVIEW, 'A1', 'fix', 'Done.\r')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: Done.\n', text)
        self.assertNotIn('\r', text)
        env = dict(os.environ, LC_ALL='C', PYTHONUTF8='0', PYTHONCOERCECLOCALE='0', PYTHONIOENCODING='')
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'a.review')
            with open(path, 'w', encoding='utf-8') as file:
                file.write(REVIEW.replace('Text of A1.', 'Text of A1, café.'))
            # By its own first line, which asks for Python's UTF-8 mode
            done = subprocess.run([SCRIPT, path, 'A1', 'fix', 'Café — done.'],
                                  capture_output=True, text=True, env=env)
            self.assertEqual(done.returncode, 0, done.stderr)
            with open(path, encoding='utf-8') as file:
                text = file.read()
            self.assertIn('Text of A1, café.', text)
            self.assertIn('- Fix: Café — done.\n', text)

    def test_a_lone_carriage_return_that_ends_the_last_line_stays_only_while_the_line_is_last(self):
        # A file with no line break after its last line, which a `\r` ends
        for end in ['\n', '\r\n']:
            ended = REVIEW.replace('\n', end).replace(f'{end}- Fix: Changed in abc123.{end}', '\r')
            done, text = run(ended, 'A1', 'status', 'fixed')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue(text.endswith('- Details: Text of C3.\r'), repr(text[-40:]))
            # A field put after it gives it the file's own ending alone
            done, text = run(ended, 'C3', 'fix', 'Done.')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue(
                text.endswith(f'- Details: Text of C3.{end}- Fix: Done.'), repr(text[-40:]))
            # Of two, the first stays in its line
            done, text = run(ended + '\r', 'C3', 'fix', 'Done.')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue(
                text.endswith(f'- Details: Text of C3.\r{end}- Fix: Done.'), repr(text[-40:]))

    def test_a_symlink_and_the_mode_stay(self):
        with tempfile.TemporaryDirectory() as folder:
            real = os.path.join(folder, 'real.review')
            link = os.path.join(folder, 'link.review')
            with open(real, 'w') as file:
                file.write(REVIEW)
            # A mode other than mkstemp's own, 0o600, so that only keeping it passes
            os.chmod(real, 0o640)
            os.symlink(real, link)
            done = subprocess.run([sys.executable, SCRIPT, link, 'A1', 'status', 'fixed'],
                                  capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue(os.path.islink(link))
            with open(real) as file:
                self.assertIn('Fixed: A1, C3', file.read())
            self.assertEqual(os.stat(real).st_mode & 0o777, 0o640)
            self.assertEqual(sorted(os.listdir(folder)), ['link.review', 'real.review'])

    def test_runs_at_once_apply_in_turn(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'a.review')
            for _ in range(20):
                with open(path, 'w') as file:
                    file.write(REVIEW)
                runs = [subprocess.Popen([sys.executable, SCRIPT, path, id, 'status', 'fixed'],
                                         stderr=subprocess.PIPE, text=True)
                        for id in ['A1', 'B2']]
                for one in runs:
                    self.assertEqual(one.wait(), 0, one.stderr.read())
                    one.stderr.close()
                with open(path) as file:
                    text = file.read()
                self.assertIn('\nFixed: A1, B2, C3\n', text)
                self.assertNotIn('Open:', text)
                self.assertEqual(os.listdir(folder), ['a.review'])


if __name__ == '__main__':
    unittest.main()
