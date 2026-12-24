import os
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'findings')

REVIEW = '''# Review

- Header item

## Findings

### A1. First

- Status: Fixed

Text of A1.

### B2. Second

- Status: Open

#### A detail heading inside B2

More of B2.

### C3. Third

- Status: Declined

```sh
# A shell comment, no heading
```

### XIG1. An outside reporter's

- Status: Open

## Notes

After the findings.
'''


def run(*ids, text=REVIEW):
    with tempfile.NamedTemporaryFile('w', suffix='.review', delete=False, newline='') as file:
        file.write(text)
    try:
        # Read as bytes, as text mode would turn a lone CR into a line break
        ran = subprocess.run([sys.executable, SCRIPT, file.name, *ids], capture_output=True)
        ran.stdout, ran.stderr = ran.stdout.decode(), ran.stderr.decode()
        return ran
    finally:
        os.unlink(file.name)


def euc_jp_in(folder):
    """Make a locale in the folder whose encoding cannot hold every path,
    and return its name in a list,
    which is empty where it cannot be made, as on macOS or with no `localedef`."""
    name = 'ja_JP.eucJP'
    if not shutil.which('localedef'):
        return []
    made = subprocess.run(['localedef', '-i', 'ja_JP', '-f', 'EUC-JP', os.path.join(folder, name)],
                          capture_output=True)
    return [name] if made.returncode == 0 else []


class FindingsTest(unittest.TestCase):
    def test_prints_the_named_findings_whole_in_the_file_order(self):
        ran = run('C3', 'B2')
        self.assertEqual(ran.returncode, 0)
        self.assertEqual(
            ran.stdout,
            '### B2. Second\n\n- Status: Open\n\n#### A detail heading inside B2\n\nMore of B2.\n\n'
            '### C3. Third\n\n- Status: Declined\n\n```sh\n# A shell comment, no heading\n```\n\n',
        )

    def test_a_number_holds_the_digits_0_to_9_alone(self):
        ran = run('G\u0662', text=REVIEW.replace('### B2.', '### G\u0662.'))
        self.assertNotEqual(ran.returncode, 0)
        self.assertEqual(ran.stdout, '')

    def test_a_finding_runs_past_a_hash_line_of_fenced_code(self):
        self.assertIn('# A shell comment, no heading\n```\n\n', run('C3').stdout)

    def test_fenced_code_hides_no_heading_after_it_as_the_plugin_reads_it(self):
        # A fence left open in a field, a fence quoted in a longer one,
        # and inline code at a line's start
        for shape in ['- Details:\n  ```sh\n  make\n',
                      '````md\n```sh\n# Build it\n```\n### Z9. Quoted\n````\n',
                      '```a``` is inline code.\n']:
            ran = run('B2', 'C3', text=REVIEW.replace('More of B2.\n', f'More of B2.\n{shape}'))
            self.assertEqual(ran.returncode, 0, shape)
            self.assertIn(shape, ran.stdout)
            self.assertIn('### C3. Third', ran.stdout)
        # A fence at a line's start that no fence closes holds no line
        ran = run('C3', 'XIG1', text=REVIEW.replace('```\n\n###', '```\n```sh\nmake\n\n###'))
        self.assertEqual(ran.returncode, 0, ran.stderr)
        self.assertIn('```sh\nmake\n\n### XIG1', ran.stdout)

    def test_a_fence_closes_only_at_a_bare_line_of_its_own_mark(self):
        # At any indent of spaces and tabs alone, as the plugin reads it,
        # and one of tildes opens whatever its info string holds
        for shape in ['```\n~~~\n### Z9. Not a finding\n~~~\n```\n',
                      '```\n\x1c```\n### Z9. Quoted\n```\n',
                      '~~~ `md`\n```\n### Z9. Quoted\n~~~\n',
                      '```\n```sh\n### Z9. Not a finding\n```\n',
                      '  ```sh\n  one\n\n  two\n```\n```\n### Z9. Quoted\n```\n',
                      # With only spaces, tabs and carriage returns for blanks
                      *[f'```\n### Z9. Quoted\n```{c}\n' for c in (' ', '\t', '\r\r')],
                      *[f'  ```sh\n  one\n{c}\n  ```\n```\n### Z9. Quoted\n```\n' for c in (' ', '\t', '\r\r')],
                      *[f'```\n```{c}\n### Z9. Quoted\n```\n' for c in '\x1c\x1f\x85'],
                      '  ```sh\n  one\n\x1c\n```\n### Z9. Quoted\n```\n',
                      *[f'  ```sh\n  one\n{c}{c}y\n```\n### Z9. Quoted\n```\n' for c in '\x1c\xa0']]:
            ran = run('B2', text=REVIEW.replace('More of B2.\n', f'More of B2.\n{shape}'))
            self.assertEqual(ran.returncode, 0, shape)
            self.assertTrue(ran.stdout.endswith(f'More of B2.\n{shape}\n'), shape)

    def test_an_outside_reporters_finding_prints_by_its_id(self):
        # Also where it runs to the file's end
        for text in [REVIEW, REVIEW[:REVIEW.index('## Notes')]]:
            ran = run('XIG1', text=text)
            self.assertEqual(ran.returncode, 0)
            self.assertEqual(ran.stdout, "### XIG1. An outside reporter's\n\n- Status: Open\n\n")

    def test_a_finding_numbered_without_a_letter_prints_beside_lettered_ones(self):
        ran = run('A1', '3', text=REVIEW.replace('### C3.', '### 3.'))
        self.assertEqual(ran.returncode, 0, ran.stderr)
        self.assertEqual(ran.stdout, '### A1. First\n\n- Status: Fixed\n\nText of A1.\n\n### 3. Third\n\n'
                                     '- Status: Declined\n\n```sh\n# A shell comment, no heading\n```\n\n')

    def test_a_finding_ends_at_a_heading_of_level_3_or_above(self):
        ran = run('XIG1')
        self.assertEqual(ran.returncode, 0, ran.stderr)
        self.assertNotIn('Notes', ran.stdout)
        # A deeper heading, even one named as a finding, is the finding's own
        deeper = REVIEW.replace('More of B2.\n', '#### C3. A step named like C3\n\nMore of B2.\n')
        ran = run('B2', 'C3', text=deeper)
        self.assertEqual(ran.returncode, 0, ran.stderr)
        self.assertIn('#### C3. A step named like C3\n\nMore of B2.\n\n### C3. Third', ran.stdout)
        self.assertEqual(ran.stdout.count('C3. '), 2)
        # A heading of another level names no finding, as for the plugin and set-fields
        for other in ['## C3. Third', '#### C3. Third', '### C3.Third']:
            ran = run('C3', text=REVIEW.replace('### C3. Third', other))
            self.assertNotEqual(ran.returncode, 0, other)
            self.assertIn('no finding C3', ran.stderr)

    def test_lines_break_at_line_feeds_alone(self):
        # A form feed, a U+2028 or a lone CR before a fence's mark opens no fence
        for mark in ['\f', '\u2028', '\r', '\x85']:
            text = REVIEW.replace('Text of A1.', f'Text of A1, "done{mark}```".')
            ran = run('A1', 'B2', text=text)
            self.assertEqual(ran.returncode, 0, repr(mark))
            self.assertIn(f'done{mark}```', ran.stdout)
            self.assertIn('### B2. Second', ran.stdout)
        # The file's last line keeps its lack of a line break
        ran = run('XIG1', text=REVIEW[:REVIEW.index('\n## Notes')].rstrip('\n'))
        self.assertEqual(ran.stdout, "### XIG1. An outside reporter's\n\n- Status: Open")

    def test_utf_8_is_read_and_printed_whatever_the_locale(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'café—日本語.review')
            with open(path, 'w', encoding='utf-8') as file:
                file.write(REVIEW.replace('Text of A1.', 'Text of A1, café ✓.'))
            for locale in ['C', *euc_jp_in(folder)]:
                env = dict(os.environ, LC_ALL=locale, LANG='C', PYTHONUTF8='0', PYTHONCOERCECLOCALE='0',
                           LOCPATH=folder)
                # By its own first line, which asks for Python's UTF-8 mode
                ran = subprocess.run([SCRIPT, path, 'A1'], capture_output=True, env=env)
                self.assertEqual(ran.returncode, 0, ran.stderr)
                self.assertIn('Text of A1, café ✓.', ran.stdout.decode('utf-8'))

    def test_a_file_it_cannot_read_fails_in_a_line(self):
        # The undecodable file holds the finding asked for, so only a failed decode fails it
        for content in [None, b'### A1. Caf\xe9\n\n- Status: Open\n']:
            with tempfile.TemporaryDirectory() as folder:
                path = os.path.join(folder, 'a.review')
                if content is not None:
                    with open(path, 'wb') as file:
                        file.write(content)
                ran = subprocess.run([sys.executable, SCRIPT, path, 'A1'],
                                     capture_output=True, text=True)
                self.assertNotEqual(ran.returncode, 0)
                self.assertTrue(ran.stderr.startswith('findings: '), ran.stderr)
                self.assertNotIn('Traceback', ran.stderr)
                if content is not None:
                    self.assertIn('utf-8', ran.stderr.lower())

    def test_a_missing_finding_fails_naming_it(self):
        # Also a number whose finding has a letter
        for ids, text in [(['A1', 'D4'], REVIEW), (['3'], REVIEW)]:
            ran = run(*ids, text=text)
            self.assertNotEqual(ran.returncode, 0)
            self.assertIn(f'no finding {ids[-1]} in', ran.stderr)
            self.assertEqual(ran.stdout, '')
        ran = run()
        self.assertNotEqual(ran.returncode, 0)
        self.assertIn('Usage', ran.stderr)


if __name__ == '__main__':
    unittest.main()
