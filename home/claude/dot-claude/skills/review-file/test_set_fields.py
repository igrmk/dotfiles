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

```
### A1. Quoted
- Status: open
```
- Fix: Change it too.

### C3. Third
- Status: fixed
- Category: docs
- Severity: minor
- Path: c.py:3
- Details: Text of C3.
- Fix: Changed in abc123.
'''


def run(text, *args):
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, 'a.review')
        with open(path, 'w', newline='') as file:
            file.write(text)
        done = subprocess.run(
            [sys.executable, SCRIPT, path, *args], capture_output=True, text=True)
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
        # A number of theirs that no heading has drops out, as a removed finding's or a round's
        for status in ['Open: A1, B2, Z9', 'Fixed: in round 3, see PR 42.\n\nOpen: A1, B2']:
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
        self.assertTrue(text.endswith('- Raised by: Igor.\n- Fix: Reworded.\n'))
        self.assertIn('Fixed: C3, XIG1', text)

    def test_fenced_code_holds_no_field_and_ends_no_finding(self):
        quoting = REVIEW.replace(
            '- Details: Text of A1.\n- Failure: It fails.\n- Fix: Change it.\n',
            '- Details: Text of A1, quoting:\n\n'
            '````md\n```sh\n# Build it\n```\n- Fix: Example.\n````\n'
            '\n- Failure: It fails, as this shows:\n```\n- Progress: Quoted.\n```\n')
        done, text = run(quoting, 'A1', 'fix', 'Done.', 'A1', 'progress', 'Half done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Path: a.py:1\n- Progress: Half done.\n- Details:', text)
        self.assertIn('- Fix: Example.\n````\n', text)
        self.assertTrue(finding(text, 'A1').endswith(
            '- Progress: Quoted.\n```\n- Fix: Done.\n'))
        # A fence left open in a field, inline code at a line's start,
        # and a fence left open at a line's start, which holds no line, hide no finding after them
        for shape, before in [('  ```sh\n  make\n', '- Failure: It fails.\n'),
                              ('```a``` is inline code.\n', '- Failure: It fails.\n'),
                              ('```sh\nmake\n', '- Fix: Change it too.\n')]:
            done, text = run(REVIEW.replace(before, f'{shape}{before}'))
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('Open: A1, B2\n\nFixed: C3\n', text)

    def test_a_finding_whose_heading_is_in_a_code_fence_fails_where_it_is_named(self):
        # As a fence left open at a line's start swallows it, before the edits or after them,
        # its number with a letter or without, named by a status line, by a line that continues one,
        # as second there before the last such line, or by an edit,
        # or run over by an edited field, which would delete it, though no status line names it
        before = REVIEW.replace('- Fix: Change it.\n', '- Fix: Run:\n```sh\nmake\n')
        after = REVIEW.replace('- Fix: Change it too.\n', '```sh\nmake\n- Fix: Change it too.\n')
        bare = before.replace('A1', '1').replace('B2', '2').replace('C3', '3')
        new = '\n### D4. New\n- Status: open\n- Path: d.py:4\n'
        fence = 'Run:\n```\nmake check\n```'
        swallows = REVIEW.replace('abc123.\n', 'abc123:\n```sh\nmake\n') + new + fence + '\n'
        named = 'set-fields: {}, which the status lines name, has its heading in a code fence;'
        for text, args, message in [
                (bare, (), named.format('2')),
                (before.replace('Open: A1, B2\n', 'Open: A1,\nZ8, B2,\nZ9\n'), (),
                 named.format('B2')),
                (bare.replace('Open: 1, 2\n', 'Open: 1,\n8, 2,\n9\n'), (), named.format('2')),
                (after, ('C3', 'fix', fence), named.format('C3')),
                (before, ('B2', 'status', 'fixed'),
                 'set-fields: B2 has its heading in a code fence;'),
                (before, ('B5', 'status', 'fixed'), 'set-fields: no finding B5;'),
                (bare, ('1', 'fix', 'Done.'),
                 'set-fields: 1: its fix field runs over the heading of 2 in a code fence;'),
                (swallows, ('C3', 'fix', ''),
                 'set-fields: C3: its fix field runs over the heading of D4 in a code fence;')]:
            done, written = run(text, *args)
            self.assertIn(message, done.stderr)
            self.assertIn('unchanged', done.stderr)
            self.assertEqual(written, text)
        # But a heading in fenced code that no status line names fails nothing,
        # and shows on stderr once, as the plugin names it, as one that a fence swallows,
        # but for a number with no letter beside findings with letters,
        # nor does an edit of a field whose fenced code quotes a heading
        # of a number that a finding has or that the plugin takes for none
        bare = REVIEW.replace('A1', '1').replace('B2', '2').replace('C3', '3')
        quotes = '- Fix: Run:\n```md\n### 1. Install\n### B2. Quoted\n```\n'
        for text, args, id in [
                (swallows, ('A1', 'fix', 'Done.'), 'D4'),
                (REVIEW + '\n```sh\nmake\n' + new, ('D4', 'fix', fence), 'D4'),
                (REVIEW.replace('### A1. Quoted', '### A12. <summary>\n' * 2), (), 'A12'),
                (bare.replace('### 1. Quoted', '### 9. Install'), (), '9'),
                (REVIEW.replace('### A1. Quoted', '### 1. Install'), (), None),
                (bare.replace('### 1. Quoted', '### 9. Install')
                 + '\n### XIG1. From outside\n- Status: open\n- Path: x.py:1\n', (), None),
                (REVIEW.replace('- Fix: Change it.\n', quotes), ('A1', 'fix', 'Done.'), None)]:
            done, written = run(text, *args)
            self.assertEqual(done.returncode, 0, done.stderr)
            note = f'set-fields: {id} has its heading in a code fence, so no status line names it\n'
            self.assertEqual(done.stderr, note if id else '')
        # And one that an edit takes out of fenced code counts, as a fence it opens closes another
        unfenced = REVIEW.replace('Open: A1, B2', 'Open: A1, B2, E5') + new + (
            '\n```\none\n```\ntwo\n```\n### E5. Newer\n- Status: open\n- Path: e.py:5\n```\n')
        done, text = run(unfenced, 'D4', 'declined', 'Not worth it:\n```')
        self.assertEqual(done.stderr, '')
        self.assertIn('Open: A1, B2, D4, E5\n', text)

    def test_a_bare_number_that_a_status_line_names_is_a_finding_beside_lettered_ones(self):
        # So an edit that would delete it, as its heading is in the field's fenced code, fails
        mixed = REVIEW.replace('C3', '3')
        self.assertEqual(run(mixed, 'A1', 'status', 'fixed')[0].returncode, 0)
        left_open = mixed.replace('- Fix: Change it too.\n', '- Fix: Run:\n```sh\nmake\n') + '```\n'
        for args, message in [
                (('B2', 'fix', 'Done.'),
                 'set-fields: B2: its fix field runs over the heading of 3 in a code fence;'),
                (('A1', 'status', 'fixed'),
                 'set-fields: 3, which the status lines name, has its heading in a code fence;'),
                (('3', 'status', 'open'), 'set-fields: 3 has its heading in a code fence;')]:
            done, text = run(left_open, *args)
            self.assertIn(message, done.stderr)
            self.assertEqual(text, left_open)

    def test_two_findings_with_one_id_fail_the_call(self):
        twice = REVIEW + '\n### A1. Again\n- Status: fixed\n- Path: d.py:4\n'
        for args in [(), ('A1', 'status', 'fixed'), ('B2', 'status', 'fixed')]:
            done, text = run(twice, *args)
            self.assertIn('set-fields: two findings have the ID A1;', done.stderr)
            self.assertEqual(text, twice)

    def test_a_fence_ends_only_where_it_closes(self):
        # A fence closes only at a line of its own character with nothing after its mark,
        # at any indent of spaces and tabs alone, as the plugin reads it,
        # and one of tildes opens whatever its info string holds
        for shape in ['```\n~~~\n### C3. Quoted\n~~~\n```\n',
                      '```\n\x1c```\n### C3. Quoted\n```\n',
                      '~~~ `md`\n```\n### C3. Quoted\n~~~\n',
                      '```\n```sh\n### C3. Quoted\n```\n',
                      '  ```sh\n  make\n```\n',
                      # With only spaces, tabs and carriage returns for blanks
                      *[f'```\n### C3. Quoted\n```{c}\n' for c in (' ', '\t', '\r\r')],
                      *[f'  ```sh\n  one\n{c}\n  ```\n```\n### C3. Quoted\n```\n' for c in (' ', '\t', '\r\r')],
                      *[f'```\n```{c}\n### C3. Quoted\n```\n' for c in '\x1c\x1f\x85'],
                      '  ```sh\n  one\n\x1c\n```\n### C3. Quoted\n```\n',
                      *[f'  ```sh\n  one\n{c}{c}y\n```\n### C3. Quoted\n```\n' for c in '\x1c\xa0']]:
            done, text = run(
                REVIEW.replace('- Fix: Change it.\n', f'{shape}- Fix: Change it.\n'),
                'A1', 'fix', 'Done.')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn(f'{shape}- Fix: Done.\n', text)
        # An indented fence holds its empty lines, closed or left open till its field ends
        done, text = run(
            REVIEW.replace('- Fix: Change it.\n', '  ```\n  one\n\n  two\n  ```\n'),
            'A1', 'fix', 'Done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(finding(text, 'A1').endswith('  one\n\n  two\n  ```\n- Fix: Done.\n'))
        done, text = run(REVIEW.replace('- Path: a.py:1\n', (
            '- Path: a.py:1\n- Declined: Nothing calls it:\n  ```sh\n  grep -r it\n\n'
            '  grep -r them\n')), 'A1', 'declined', '')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(text, REVIEW)

    def test_a_field_set_again_replaces_its_lines(self):
        done, text = run(REVIEW, 'B2', 'fix', 'Changed in def456:\nboth places.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: Changed in def456:\n  both places.\n', text)
        self.assertNotIn('Change it too', text)
        self.assertIn('### A1. Quoted\n- Status: open\n', text)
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
        other = REVIEW.replace('### B2. Second', '### B2: Second')
        done, text = run(other, 'A1', 'status', 'fixed')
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
        self.assertIn('set-fields: A5 has no Status field;', done.stderr)
        self.assertEqual(text, bare)

    def test_the_status_lines_are_rebuilt_where_they_were_keeping_the_notes(self):
        notes = REVIEW.replace(
            'Open: A1, B2\n\nFixed: C3\n',
            '```\n## Status\n```\n\n#4 tracks B2.\n\nOpen: A1, B2\nB2 waits on the user.\n'
            'Note: B2 stays Open: the user decides.\n  \nFixed: C3\n  \n'
            'Open: issues that wait for feedback.\n\n'
            'Accepted:\n- B2, if the user agrees.\n')
        done, text = run(notes, 'A1', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('## Status\n\nNothing to post.\n\n```\n## Status\n```\n\n#4 tracks B2.\n'
                      '\nOpen: B2\n\nFixed: A1, C3\n\nB2 waits on the user.\n'
                      'Note: B2 stays Open: the user decides.\n'
                      '\nOpen: issues that wait for feedback.\n'
                      '\nAccepted:\n- B2, if the user agrees.\n\n## Findings', text)
        # A section with no status lines gets them after its notes
        self.assertEqual(run(REVIEW.replace('Open: A1, B2\n\nFixed: C3\n', ''))[1], REVIEW)

    def test_a_text_keeps_its_lines_but_no_empty_one(self):
        done, text = run(
            REVIEW, 'A1', 'fix', 'Done.\n', 'A1', 'progress', '\n- Done: this\n- Left: that')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn(
            '- Path: a.py:1\n- Progress:\n  - Done: this\n  - Left: that\n- Details:', text)
        self.assertIn('- Fix: Done.\n\n### B2.', text)
        done, text = run(REVIEW, 'A1', 'fix', 'Moved a → b.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: Moved a → b.\n', text)
        for empty in ['', '  ']:
            done, text = run(REVIEW, 'A1', 'fix', f'Done:\n{empty}\nboth places.')
            self.assertIn('empty line', done.stderr)
            self.assertEqual(text, REVIEW)

    def test_a_field_runs_over_its_indented_lines_right_under_it(self):
        shapes = REVIEW.replace(
            '- Fix: Change it.\n',
            '- Fix: Change it,\n\tin two places.\nLazy line.\n  Not of it.\n\n  Nor this.\n')
        done, text = run(shapes, 'A1', 'fix', 'New.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: New.\nLazy line.\n  Not of it.\n\n  Nor this.\n', text)
        # A line of spaces alone ends a field, as an empty line does
        spaces = REVIEW.replace('- Fix: Change it.\n', '- Fix: Change it.\n  \n  Not of it.\n')
        done, text = run(spaces, 'A1', 'fix', 'New.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: New.\n  \n  Not of it.\n', text)

    def test_older_layouts_and_other_fences_and_headings(self):
        older = REVIEW.replace('- Status: fixed\n', '- Status: Fixed\n').replace(
            '- Details: Text of A1.\n',
            '- Details: Text of A1:\n~~~\n### B2. Quoted\n~~~\n').replace(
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

    def test_a_finding_with_no_path_is_no_comment_while_it_has_a_category_or_a_severity(self):
        # Its fields run over a fence at a line's start, as an ordinary finding's do
        pathless = REVIEW.replace('- Path: a.py:1\n- Details: Text of A1.\n',
                                  '- Details: Text of A1:\n```\nmake\n```\n')
        for kept in [pathless, pathless.replace('- Category: correctness\n', ''),
                     pathless.replace('- Severity: minor\n- Round: 1', '- Round: 1')]:
            done, text = run(kept, 'A1', 'fix', 'Changed.')
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('```\nmake\n```\n- Failure: It fails.\n- Fix: Changed.\n', text)
            self.assertNotIn('Change it.', finding(text, 'A1'))

    def test_fenced_code_in_the_status_section_stays_as_it_is(self):
        quoting = REVIEW.replace('Nothing to post.\n', (
            'Nothing to post.\n\n```\nOpen: X1\n```\n\n'
            'A note:\n\n```\nFixed: A7\n\n\n    code\n```\n'))
        done, text = run(quoting, 'A1', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('```\nOpen: X1\n```\n\nA note:\n\n```\nFixed: A7\n\n\n    code\n```\n'
                      '\nOpen: B2\n\nFixed: A1, C3\n\n## Findings', text)

    def test_an_indented_fence_left_open_ends_at_its_last_line_that_is_not_empty(self):
        at_end = REVIEW + '- Notes: Run:\n  ```sh\n  make\n\n  make check\n'
        done, text = run(at_end, 'C3', 'fix', 'Done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(text.endswith(
            '- Fix: Done.\n- Notes: Run:\n  ```sh\n  make\n\n  make check\n'),
                        text[-120:])
        last = REVIEW.replace('- Fix: Changed in abc123.\n',
                              '- Fix: Run:\n  ```sh\n  make\n\n  make check\n')
        done, text = run(last, 'C3', 'fix', 'Done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(text.endswith('- Details: Text of C3.\n- Fix: Done.\n'), text[-120:])
        # One that a line indented less ends keeps the empty line before the next heading
        before = REVIEW.replace('- Fix: Change it too.\n',
                                '- Fix: Run:\n  ```sh\n  make\n')
        done, text = run(before, 'B2', 'fix', 'Done.')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('- Fix: Done.\n\n### C3. Third', text)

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
        # A line that the "Status" section keeps keeps its own ending, in fenced code too
        done, text = run(REVIEW.replace('Nothing to post.\n', 'Nothing to post.\r\n'),
                         'A1', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('## Status\n\nNothing to post.\r\n\nOpen: B2\n', text)
        fenced = REVIEW.replace('Nothing to post.\n', 'Nothing to post.\n\n```\nFixed: A7\r\n```\n')
        done, text = run(fenced, 'A1', 'status', 'fixed')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn('Nothing to post.\n\n```\nFixed: A7\r\n```\n', text)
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
        env = dict(os.environ, LC_ALL='C', LANG='C', PYTHONUTF8='0')
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'a.review')
            with open(path, 'w', encoding='utf-8') as file:
                file.write(REVIEW.replace('Text of A1.', 'Text of A1, café.'))
            done = subprocess.run([sys.executable, SCRIPT, path, 'A1', 'status', 'fixed'],
                                  capture_output=True, text=True, env=env)
            self.assertEqual(done.returncode, 0, done.stderr)
            with open(path, encoding='utf-8') as file:
                self.assertIn('Text of A1, café.', file.read())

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
