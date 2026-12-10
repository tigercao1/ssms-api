# Letter of engagement template

`template.txt` is the body of the letter of engagement that `GET /me/employment-letter/letter.pdf`
fills in and renders to a one-page PDF (`src/documents/employment-letter-pdf.ts`). The letterhead
(logo, Serendipity Snow Inc. name, address and contact details) and the footer with the reference
are drawn by code from `src/documents/letterhead.ts`, not by the template. Edit the file to change
the wording; no code change is needed.

- A line that starts with `# ` is the heading.
- Line breaks are kept, a blank line adds paragraph spacing, and long lines wrap to the page width.
- English and Simplified Chinese text both render (Noto Sans SC from `assets/fonts`).
- Instructors are independent contractors: never use "employed", "employee", "employment" or
  "full-time" in the wording. A spec checks the rendered letter for these words.

| Placeholder | Value |
|---|---|
| `{{legal_name}}` | The instructor's legal first and last name |
| `{{issue_date}}` | Today in Toronto, e.g. October 19, 2026 |
| `{{reference}}` | The letter reference, e.g. SSL-20261019-4F2A9C, unique per instructor and issue date |
| `{{season}}` | The current season key, e.g. 2026/27 |
| `{{season_start}}` | First day of the current season, e.g. November 1, 2026 |
| `{{season_end}}` | Last day of the current season, e.g. April 30, 2027 |
| `{{email}}` | The instructor's email address |
| `{{certifications}}` | The instructor's verified certifications as a whole paragraph, or nothing (see below) |

`{{certifications}}` stands on its own paragraph. With at least one verified certification it becomes
"<legal name> holds the following certification(s), verified by Serendipity Snow Inc. against the
certificate(s) on file:" followed by one line per certification, for example "CASI Level 2 (snowboard
instructor), valid until November 30, 2027". A certification counts only when its current upload is
approved, has a verified level and is valid on the issue date; the verified level is printed, never
the self-reported one. An instructor with no verified certification cannot get a letter (the status is
`onboarding_incomplete`).

The CEO signature comes from the `LETTER_SIGNATURE_PNG` secret, a base64 PNG under 200 KB. It is
drawn about 40 pt tall above the last paragraph of the template (the typed name). Unset, the letter
carries the typed name only; set but not a valid PNG, generation fails with a 500. The signature
image is never committed to the repository.

Any other `{{...}}` in the template makes generation fail, so a typo is caught by the tests rather
than printed on a letter.
