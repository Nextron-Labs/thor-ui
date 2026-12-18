# Working with findings

How to hide the noise, mark what matters, write notes, hand findings over, search across scans, and get notified.

- [The findings table](#the-findings-table)
- [Hiding noise and marking what matters](#hiding-noise-and-marking-what-matters)
- [Matching rules](#matching-rules)
- [Analyst notes](#analyst-notes)
- [Export handover](#export-handover)
- [Search across scans](#search-across-scans)
- [Desktop notifications](#desktop-notifications)

## The findings table

- Alerts, warnings and notices appear as THOR logs them, while the scan runs. No waiting for the HTML report, no `jq` on a JSONL file.
- Filter by level and module, search, and sort by score.
- The details of a finding show its reasons, its context and the raw JSON record.
- A circled **!** after the message means THOR reported an issue for that finding, for example a log line it had to cut off. The tooltip and the top of the details say what it was.
- Errors and warnings about the scan itself are not findings. They are on the **Scan issues** tab ([details](scanning.md#skipping-an-element-a-thread-is-stuck-on)).

## Hiding noise and marking what matters

A scan of a whole system reports findings nobody needs to look at twice (an administration tool that matches a rule, the same file in a dozen folders) among the ones that matter. Two decisions on the **Findings** tab take the first kind out of the way and keep the second in sight; a third, on the **Matching rules** tab, switches off a noisy rule ([Matching rules](#matching-rules)). All are saved with the scan. None changes THOR's log or its reports.

| | |
| --- | --- |
| ![Selected text offers Copy and Filter out](screenshots/35-triage-filter-out.png) | ![The message after Filter out](screenshots/36-triage-message.png) |
| Select text in the list or in the details: Copy, or Filter out (a real scan of a Windows image) | The message says what was hidden, by level, and offers Undo and Review; it stays until it is closed |
| ![Filters that hide findings, and a relevant finding](screenshots/37-triage-hidden-and-relevant.png) | ![The details of a relevant finding](screenshots/38-triage-details.png) |
| Two filters hide 5,190 findings; the one finding marked relevant stays, first | THOR's level and score are tags, without an outline; the reasons, Relevant, Copy and Close are buttons |

### Filter out

Select text anywhere in the findings, in the list or in the details of one. A small menu appears beside it with **Copy** and **Filter out**. Filter out hides every finding of the scan that contains that text, now and as new ones arrive while the scan runs.

**What counts as a match:**

- Plain text, not case sensitive, at least three characters. A shorter one is found in far too many findings.
- It is looked for where the search box looks: the path, name and folder of the object, THOR's message, the module, the rule names and the texts of the reasons, the first strings THOR matched, the line of a log finding, and the hashes of the file.
- In hashes only from 8 characters on: a few characters of a hash are found in half of all hashes by chance.
- Not THOR's score or level. Selecting the score, the level or the number of reasons offers nothing.
- A selection over several lines of a row, or on both sides of the "…" of a shortened path, becomes several parts. A finding is hidden when it contains all of them.
- Only the text of a finding offers Filter out. The labels and headings of the details do not.
- In a finished scan, a text that no finding contains is not kept (it would hide nothing). While a scan runs it is, for the findings still to come. A filter that comes with an [imported filter set](#reuse-filters-across-cases) is always kept.

**A filter can hide more than you expect.** A finding is hidden when the text is in *any* of its reasons, also when another rule is its main reason. In the scan above, hiding the rule "WinSxS Executable File Creation By Non-System Process" also took 8 Warnings of a malware persistence rule with it. That is why:

- the message gives the levels;
- every filter can show what it hides (the eye in the list of filters). The list then holds exactly the findings that contain its text, sorted and searchable like any other, and marking one of them relevant brings it back.

**The message after Filter out:**

- It says what happened, by level ("Hid 4,126 findings (14 Warnings, 4,112 Notices) that contain …"), with **Undo**, **Review** and, while the list of filters is closed, **Show filters**.
- A message with buttons stays until it is closed or the next message takes its place, so Undo can be reached however long the reading takes, also with the keyboard.
- A message without buttons goes by itself: after four seconds, a warning after ten.
- When it is closed with its X, the **Hidden** button lights up and rings for a moment: that is where the filters are. Undo and Review do not ring, because nothing is left to point at.
- While a scan runs, an Alert or a Warning that arrives and that a filter hides at once is said in a banner above the list (*A filter hid 1 Alert that arrived since it was set*), with **Review**. It stays until it is looked at or put away.

### The Hidden button

The **Hidden** button in the filter bar says how many findings the text filters and the [hidden rule matches](#matching-rules) hide, as the chips beside it count findings.

- With a filter set it is amber, and the count beside the list reads "4,644 of 9,834 shown".
- It opens the list of filters. Each filter shows what it hides by level in words ("7 Warnings, 7 Notices"), the eye, and an X that removes it.
- A field in that list takes a typed or pasted text. That is also how to set a filter without the pointer.
- **Remove all** (it asks first) and **Undo** are there too.
- Removing a filter lists its findings again, unless another filter hides them.
- Under **Rules with hidden matches** it lists the rules whose matches you hid on the Matching rules tab, with what each hides, the eye to look at those findings, and an X that shows the rule's matches again.
- **Import…** and **Export…** take the filters and hidden rule matches from one case to the next ([below](#reuse-filters-across-cases)).

### Relevant

**Marking.** The star at the start of a row (it shows where the pointer is; **M** does the same on the active row) and the **Mark relevant** button in the details mark a finding as relevant, and take the mark off again. The button then reads **Relevant** and is filled violet.

**How relevant findings are shown:**

- They are listed first whatever the sort, with a violet bar and tint, and a line under the last of them. Among themselves they follow the sort, and so do the others.
- The **Relevant** chip in the filter bar lists only these.
- The mark is your own information and is shown as such: THOR's score and level stay as THOR gave them, and the details say so.
- In the header of the details, THOR's level and score are tags (filled, no outline, nothing to click). What you can do (the reasons, **Mark relevant**, Copy, Close) are buttons with an outline.

**A mark does not move its row at once.** The row stays where it is, with its star, until the list is sorted, filtered, searched or refreshed. Then the relevant findings come first. So the row under the cursor is still the one that was marked, and **M** again takes the mark off it. A key held down, or a double click on a star, counts once.

**Reset view** in the filter bar clears the search, the level, the module, the rule and the chips. The text filters and the hidden rule matches stay.

### How the decisions work together

- **A filter never hides a relevant finding,** and neither does hiding the matches of a rule. Marking is a decision about that finding, a filter one about a text, and the finding you singled out should not disappear behind a broad text.
  - A relevant finding that a filter or hidden rule matches would otherwise hide carries a small crossed eye, and the list of filters says how many there are.
  - Take the mark off and the filter hides it once the list is sorted, filtered or refreshed.
- **The search, the level and the module filters still apply to relevant findings:** they are what you are looking through right now.
- **A running scan keeps its findings in place while you read.** New ones are offered. **Show new findings** keeps the row you were looking at where it was, wherever the new ones sort in. The filters and the marks apply to the new findings and to those already there.
- **Coming back finds the list as you left it** (after another scan, Settings, another tab), while THOR UI runs: the level, module, search, chips, sort, the open finding, and where the list was scrolled to.

**Keyboard:**

- The arrow keys move, **Enter** opens the details, **M** marks relevant, **Esc** closes the details (a line under the list says so). While the details are open beside the list, they move along with the arrow keys (and Page Up, Page Down, Home, End): they show the finding you move to, in the same tab. A key held down shows the finding where you let go.
- Beside the list, the keyboard stays in the list. Which finding is open is said to a screen reader.
- **Esc** in a field of the details (Search reasons, the note) leaves the field first.

### Text from the evidence is shown as it is stored

Characters that are invisible or that change the reading direction are shown as marks:

- A file named `invoice` + RLO + `fdp.exe`, which other programs show as "invoiceexe.pdf", is listed as **invoice⟨RLO⟩fdp.exe**, with a ¶ before its name and a note in its details.
- Control characters are ⟨NUL⟩, ⟨ESC⟩ and so on, zero-width ones ⟨ZWSP⟩, and others ⟨U+XXXX⟩. Each mark says what it is in its tooltip.
- The search, Filter out and the handover use the same marks, so what is shown can be searched for.
- The raw record shows JSON escapes (`\u202e`). Copy copies the text as it is stored.

### Saved with the scan

The decisions are in `triage.json` in the scan's folder, next to `run.json`:

- the texts of the filters;
- the rules whose matches are hidden, by type and name (`"rules": [{ "name": "WinSCP - Potential Exfiltration Tool IOC", "kind": "Filename IOC", "createdAt": "…" }]`, only when there are any; an older THOR UI reads the file and leaves them out);
- for every relevant finding: its identity, the time it was marked, and a line about it (name, path, level, score, module), so the file can be read without the log.

```json
{
  "version": 1,
  "scan": "31fa5039",
  "updatedAt": "2026-10-16T08:40:12.000Z",
  "filters": [{ "id": "f4d1c9a07b", "text": "WinSCP - Potential Exfiltration Tool IOC", "createdAt": "2026-10-16T08:31:02.000Z" }],
  "relevant": [
    {
      "key": "qk2T0b7e9ZyH1XcV3Lw8mA",
      "at": "2026-10-16T08:39:55.000Z",
      "ref": { "time": "2026-10-14T00:41:07.512+02:00", "severity": "Warning", "score": 77, "module": "Filescan", "message": "Suspicious file found", "name": "WerFault.exe", "path": "C:\\Windows\\WinSxS\\amd64_..." }
    }
  ]
}
```

**Identity.** A finding's identity is a hash of its record in THOR's log, not its place in the list. It does not change with sorting, filtering or what has been loaded, nor when the log is read in another order. A mark whose finding is not in the log is kept and counted, never moved to another finding.

**Safe writing:**

- The file is written whole and replaced in one step.
- If it cannot be used (damaged, too large, or written by a newer version), it is kept as `triage.json.unreadable`, and the list of filters says so.
- If it is there and cannot even be read (no permission, locked for a moment by another program), nothing is written over it. What you decide holds until the app is closed, and the list of filters says that it is not saved.
- When the decisions cannot be saved (a read-only folder or share, a full disk), a banner above the list says so for as long as it is so, with **Try again**. The marks and filters hold until the app is closed.

Copy the scan's folder and the decisions come with it.

### Reuse filters across cases

The same noise comes back in every case: administration tools, the component store, the files of the collector. Take the filters of one case to the next instead of setting them again one by one.

![The preview of an import](screenshots/50-triage-import-preview.png)

*The filters of the scan of one Windows image, about to be imported into the scan of another (two real scans). One filter would take 552 Warnings with it, and is marked.*

**Export.** In the list of filters (the **Hidden** button), **Export…** writes the text filters and the [rules with hidden matches](#matching-rules) of the scan to a `<name>.thor-filters.json` file. A name and a short description are optional.

- Relevant marks and analyst notes are not exported. They belong to one case, and name findings by the hash of their record.
- The save dialog chooses the place. An export into the evidence directory of a scan is refused, also through a link. Inside a scan's results folder only a name that ends in `.thor-filters.json` is taken, so no file of a scan is ever replaced.
- The file is plain JSON, small enough to send by e-mail or keep in a Git repository. A filter of several parts (a finding must contain all of them) is a list:

```json
{
  "format": "thor-ui-filters",
  "version": 1,
  "name": "Windows client noise",
  "description": "Administration tools and component store files",
  "appVersion": "0.8.0",
  "exportedAt": "2026-12-18T11:18:02.000Z",
  "filters": [
    {
      "text": "WinSCP - Potential Exfiltration Tool IOC",
      "createdAt": "2026-12-18T11:16:40.000Z"
    },
    {
      "text": [
        "\\Windows\\WinSxS\\",
        "WerFault.exe"
      ],
      "createdAt": "2026-12-18T11:17:05.000Z"
    }
  ],
  "rules": [
    {
      "name": "LOG_SUSP_PowerShell_Keywords_Jun21_1",
      "kind": "YARA Rule",
      "createdAt": "2026-12-18T11:17:40.000Z"
    }
  ]
}
```

A rule is named by its type and its name, as THOR logs them. `rules` is there only when the matches of a rule are hidden; `filters` is always there, also when it is empty.

**Import.** **Import…** reads such a file into the scan that is open, finished or still running. Nothing is applied before you have seen what it would do:

- how many filters and rules are new, and how many are set in the scan already (skipped; case does not matter for a filter);
- how many findings the new filters and rules would hide together, by level ("would hide 1,760 findings: 552 Warnings, 1,208 Notices"), and what each one hides. A rule hides here what it would hide in this scan: only the findings that no other rule matched whose matches are not hidden;
- a warning when Warnings or Alerts are among them, with those filters marked. A broad text can hide real malware, in this case as in the last one;
- the name and description of the set, and which version of THOR UI exported it, and when.

**Import** then adds the new filters to the ones the scan has, and hides the matches of the new rules. It never replaces anything, and never shows the matches of a rule again.

- One **Undo** in the message takes the whole import back.
- Relevant findings stay in the list, as with any filter.
- The filters and rules are saved in `triage.json`, like the ones set by hand.
- A filter or rule that hides nothing in this scan is added all the same, so that the set stays whole when you export it again. A rule this scan has no finding of is kept too.
- Importing the same file again adds nothing, and says so.

**The file is checked whole before anything is applied.** It is refused, with the reason and with nothing changed, when:

- it is damaged, or is not a filter set (a scan's `triage.json` is named as such);
- it was written by a newer version of THOR UI: update THOR UI to import it;
- it holds more than 200 filters or 1,000 rules, or more than the scan has room for;
- it holds neither filters nor rules;
- one of its filters could not be typed in the list of filters: shorter than three characters, a line break in a part, more than 8 parts or 1,000 characters. The message names the filter by its number;
- one of its rules has no name or no type, a line break, or a name longer than 300 characters. The message names the rule by its number.

Everything a file holds (the texts, the rule names, the name, the description) is shown as plain text.

**Speed.** Everything is done in the main process, over every finding of the scan, not over the rows on screen. A filter looks at each finding once when it is set (a million synthetic findings: 0.4 s) and once more for every finding that arrives. Marking or removing something does not sort the scan again.

## Matching rules

The **Matching rules** tab of a scan looks at the same findings from the side of the rules: which rules matched, how often, and at what level. It is where a noisy rule is found and switched off.

![The Matching rules tab](screenshots/51-matching-rules.png)

*The rules of a real scan of a Windows image, most findings first; the matches of the IOC rule with the most findings are hidden. The details of a YARA rule say that hiding its matches would hide 417 Notices, and that 244 of its findings, its Alerts and Warnings among them, stay because other rules matched them too.*

**The list.** One row per rule (a YARA, Sigma or IOC rule, or one of THOR's own checks), sorted by number of findings. The columns:

- **Score**: the score THOR gave the rule, or the range when it differs between findings (when the list is narrow, for example beside the details, the score is in the details only);
- **Findings**: how many findings the rule matched, each once, also when it matched one finding several times;
- **Alerts**, **Warnings**, **Notices**: the same, by THOR's level of the finding;
- **Only rule**: the findings no other rule matched. These are the ones that hiding its matches takes out of the list on its own.

Every column sorts. The search box looks in the rule names and types, the menu beside it narrows the list to one type of rule, and the **Matches hidden** chip to the rules whose matches you hid. While a scan runs, the list keeps up with it.

**The details of a rule** (click its name, or the arrow keys):

- what hiding its matches would do: how many findings leave the list, by level, and how many stay and why: another rule matched them too and its matches are not hidden, they are relevant, a filter hides them already, or THOR logged only some of their reasons;
- a warning when Alerts or Warnings would leave the list. A noisy rule can also match the one file that matters;
- the folders with most of its findings (log lines and event log entries have no path in THOR's log, and are counted apart);
- the rules that matched the same findings, each a click away;
- what the rule says about itself: description, author, date, tags, references, and the false positives it names.

**Show findings** opens the Findings tab with only the findings of this rule. A chip in the filter bar names the rule; its X shows all findings again. The details of a finding offer the same for every reason: **Findings of this rule**, and **Hide matches** or **Show matches**.

**Hide matches** (the button on a rule's row, in its details, or under a reason) takes the findings of the rule out of the Findings list. **Show matches** brings them back:

- A finding leaves the list only when the matches of **every** rule that matched it are hidden. One that another rule matched too stays, as long as the matches of that rule are not hidden. In the real scan above, 244 of the 661 findings of the PowerShell keyword rule were matched by other rules too, its Alerts and Warnings among them, and stayed. This is the difference from a text filter with the rule's name, which hides every finding that mentions it.
- A finding whose reasons THOR did not all log (it says how many it counted) is never hidden by rules: its other rules are not known.
- Relevant findings stay, as with filters.
- The message says what left the list, by level, and offers **Undo**. While a scan runs, findings of the rule that arrive later are hidden too.
- The Hidden button counts the findings rules hide along with the ones filters hide. In its list, **Rules with hidden matches** has the eye, to look at the findings hidden with a rule, and the X, which shows its matches again. On the Findings tab, the line above the findings of such a rule offers **Look at hidden matches** too.
- Hidden rule matches are saved in the scan's `triage.json` ([above](#saved-with-the-scan)) and travel in [filter sets](#reuse-filters-across-cases), because the same noisy rules come back in the next image.

THOR's log and reports are not changed, and THOR still runs the rule in the next scan: hiding its matches is a decision about what THOR UI lists, like a filter.

## Analyst notes

A finding's **Analyst note** tab saves a plain-text note with the scan, apart from THOR's assessment, in `analyst-notes.json`.

- Notes save after typing stops, on leaving the field, with **Save note**, when the finding is closed, and when the window closes.
- Whenever the text differs from the saved note, the editor says **Not saved**, with **Try again**. The text is kept while the app runs, also after the finding is closed, and a banner above the list says when a note could not be saved, with a way to open it.
- The record identity is checked before saving, so a changed log cannot attach a note to a different finding.
- A notes file that cannot be read is never written over. A damaged one is kept as `analyst-notes.json.unreadable`. An entry that cannot be used is left in the file as it is.
- A row with a note carries a note mark, and the **With notes** chip lists only those.

## Export handover

**Export handover** exports every finding marked relevant, whatever the current search or filters, as a standalone HTML report or as JSON data.

**What is in it:**

- the complete THOR records (all reasons and hashes), the notes, the configuration, the versions and the scan issues;
- optionally, the findings that have a note but are not marked relevant (the dialog says how many).

It is a snapshot of selected findings, not the full report or a complete inventory of unread files. Exports are limited to 5,000 selected findings and 64 MB of source records.

**When marks or notes were not saved, or not read,** the export still works. The dialog says so before, and the report says so in a section of its own.

**Safety:**

- The save dialog chooses the destination. Evidence directories and the scan's own files are protected from being overwritten by accident. An export into an evidence directory is refused, also when the destination is reached through a link or spelled in another case.
- After the export, *Show in folder* opens the folder with the file selected.
- The HTML treats all evidence and analyst content as text, and loads no scripts or external resources.

## Search across scans

**Search** looks across the findings already loaded in THOR UI.

**What it searches:** paths, rule names (including later reasons), messages and file hashes.

- Words are combined with AND and ignore case. Matching inside hashes needs at least eight characters.
- Limit the search by severity or to selected scans, and optionally include archived scans.
- Findings hidden by triage filters are included by default and labelled. Findings marked relevant stay visible when hidden findings are left out.

**Results:**

- Each result names its scan, even when several scans have the same host name. A result found only in a file hash names that hash.
- Each link opens the original finding and checks its record identity. The scan's list opens scrolled to that finding, with the cursor on it.
- The first 5,000 matches are shown with pagination, newest scans first, and a notice when more match.
- Results are a snapshot: search again for new findings or changed triage decisions. Returning to Search keeps the query and results while the app runs.

**Also:** the scans to choose from say when each was made, and with many of them a filter narrows the list. A scan deleted after it was chosen leaves the choice. Searches use the in-memory index of findings, not clean files in audit trails or a separate database.

## Desktop notifications

Turn them on in **Settings → Notifications**, then save the settings.

**What can notify you:** a scan completed or failed, an evidence source problem, low space on the result disk, a number of findings at or above a level, and workflow runs that need a decision, fail or end.

- Notifications are silent, name the scan (or the workflow), and open it when clicked.
- Host names are opt-in. Evidence paths, note text and finding content are never included.
- Restoring old scans does not replay notifications.
- A source problem alerts once per incident. Low disk space alerts once until space recovers. Disk checks run every 30 seconds while scans are active.

**Test notification** asks the operating system to show a test, even before the settings are saved.

- The application must stay open. OS permissions and Do Not Disturb still apply.
- Windows ZIP builds may need a Start menu shortcut registered with the application's AppUserModelID. The application does not install one, and does not claim delivery when the OS does not confirm it.
- The last notification the system refused is named under Notifications.
