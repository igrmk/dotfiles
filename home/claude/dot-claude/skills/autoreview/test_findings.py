import os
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
    with tempfile.NamedTemporaryFile('w', suffix='.review', delete=False) as file:
        file.write(text)
    try:
        return subprocess.run(
            [sys.executable, SCRIPT, file.name, *ids], capture_output=True, text=True
        )
    finally:
        os.unlink(file.name)


class FindingsTest(unittest.TestCase):
    def test_prints_the_named_findings_whole_in_the_file_order(self):
        ran = run('C3', 'B2')
        self.assertEqual(ran.returncode, 0)
        self.assertEqual(
            ran.stdout,
            '### B2. Second\n\n- Status: Open\n\n#### A detail heading inside B2\n\nMore of B2.\n\n'
            '### C3. Third\n\n- Status: Declined\n\n```sh\n# A shell comment, no heading\n```\n\n',
        )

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
        # At any indent, and one of tildes opens whatever its info string holds
        for shape in ['```\n~~~\n### Z9. Not a finding\n~~~\n```\n',
                      '~~~ `md`\n```\n### Z9. Quoted\n~~~\n',
                      '```\n```sh\n### Z9. Not a finding\n```\n',
                      '  ```sh\n  one\n\n  two\n```\n```\n### Z9. Quoted\n```\n']:
            ran = run('B2', text=REVIEW.replace('More of B2.\n', f'More of B2.\n{shape}'))
            self.assertEqual(ran.returncode, 0, shape)
            self.assertTrue(ran.stdout.endswith(f'More of B2.\n{shape}\n'), shape)

    def test_an_outside_reporters_finding_prints_by_its_id(self):
        # Also where it runs to the file's end
        for text in [REVIEW, REVIEW[:REVIEW.index('## Notes')]]:
            ran = run('XIG1', text=text)
            self.assertEqual(ran.returncode, 0)
            self.assertEqual(ran.stdout, "### XIG1. An outside reporter's\n\n- Status: Open\n\n")

    def test_a_finding_ends_at_a_heading_above_its_level(self):
        self.assertNotIn('Notes', run('C3').stdout)

    def test_a_missing_finding_fails_naming_it(self):
        # A heading numbered without a letter names none, as the plugin reads it
        for ids, text in [(['A1', 'D4'], REVIEW), (['3'], REVIEW.replace('### C3.', '### 3.'))]:
            ran = run(*ids, text=text)
            self.assertNotEqual(ran.returncode, 0)
            self.assertIn(f'no finding {ids[-1]} in', ran.stderr)
            self.assertEqual(ran.stdout, '')
        ran = run()
        self.assertNotEqual(ran.returncode, 0)
        self.assertIn('Usage', ran.stderr)


if __name__ == '__main__':
    unittest.main()
