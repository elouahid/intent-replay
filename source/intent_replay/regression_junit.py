"""JUnit view of the saved regression assessment. Never re-run or re-score."""
from collections import Counter
from pathlib import Path
import re
from xml.etree import ElementTree as ET


_TIMESTAMP = re.compile(
    r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})?", re.ASCII
)


def _references(row, report_refs):
    # Do not include input paths, exception text, booking details or provider payloads.
    lines = []
    path = row["report_file"]
    if path:
        lines.append("report_file=" + Path(path).name)
        execution_id, seal = report_refs.get(path, (None, None))
        for key, value, size in (("execution_id", execution_id, 32), ("report_sha256", seal, 64),
                                 ("prepared_sha256", row.get("prepared_sha256"), 64)):
            if isinstance(value, str) and len(value) == size and re.fullmatch("[0-9a-f]+", value):
                lines.append(key + "=" + value)
    return lines


def _display(field, value):
    # The other three fields are constrained enums. Frozen final_time is free text.
    if field == "final_time" and not _TIMESTAMP.fullmatch(value):
        return "[withheld nonstandard timestamp]"
    return value


def junit_xml(summary, report_refs):
    """Return UTF-8 XML with one test per assessed branch or one error per incomplete input."""
    suite = ET.Element("testsuite", name="Intent Replay frozen booking expectations", skipped="0")
    props = ET.SubElement(suite, "properties")
    ET.SubElement(props, "property", name="run_id", value=summary["run_id"])
    ET.SubElement(props, "property", name="scope",
                  value="Local SQLite. An expected execution FAIL can match. No new model requests or human review.")
    labels = Counter()
    for index, row in enumerate(summary["cases"], 1):
        # Only validated case IDs and provider labels are available after execution.
        label = f"{row['provider']}.{row['case_id']}" if "case_id" in row else f"input-{index}"
        labels[label] += 1
        classname = "IntentReplay." + label + (f".{labels[label]}" if labels[label] > 1 else "")
        refs = _references(row, report_refs)
        if row["status"] == "ERROR":
            test = ET.SubElement(suite, "testcase", classname=classname, name="evidence")
            message = "Input, execution or evidence check incomplete. Inspect the local regression-summary.json."
            ET.SubElement(test, "error", type="IncompleteRegression", message=message).text = "\n".join(refs)
            continue
        for branch in row["branches"]:
            test = ET.SubElement(suite, "testcase", classname=classname, name=branch["implementation"])
            expected, observed = branch["expected"], branch["observed"]
            lines = ["Frozen expectation " + ("MATCH" if branch["matches"] else "MISMATCH")]
            changed = []
            for field, before in expected.items():
                after = observed[field]
                if before != after:
                    changed.append(field)
                lines.append(f"{field}: expected {_display(field, before)}, observed {_display(field, after)}")
            lines.append(f"Factual accuracy {branch['factual_accuracy']['status']} (unassessed), "
                         f"overall task {branch['overall_task']}")
            detail = "\n".join(lines + refs)
            if not branch["matches"]:
                ET.SubElement(test, "failure", type="FrozenExpectationMismatch",
                              message="Changed fields: " + ", ".join(changed)).text = detail
            else:
                ET.SubElement(test, "system-out").text = detail
    suite.set("tests", str(len(suite.findall("testcase"))))
    suite.set("failures", str(len(suite.findall("testcase/failure"))))
    suite.set("errors", str(len(suite.findall("testcase/error"))))
    ET.indent(suite)
    return ET.tostring(suite, encoding="utf-8", xml_declaration=True)
