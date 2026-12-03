use super::*;

#[test]
fn invented_literals_are_suppressed_but_explicit_values_are_copied() {
    for value in ["> 2", "= 'active'", "= $$active$$", "= E'a\\nb'"] {
        assert!(
            !grounded(value, "SELECT note FROM entries WHERE id ", ""),
            "{value}"
        );
    }
    assert!(grounded(
        "= 'active'",
        "-- Use status 'active'\nSELECT * FROM entries WHERE status ",
        ""
    ));
    assert!(grounded(
        "> 12.50",
        "SELECT * FROM entries WHERE baseline = 12.5 AND amount ",
        ""
    ));
    assert!(grounded(
        "= E'a\\nb'",
        "SELECT E'a\\nb' FROM entries WHERE note ",
        ""
    ));
    assert!(grounded(
        "= $$active$$",
        "SELECT $$active$$ FROM entries WHERE note ",
        ""
    ));
    assert!(!grounded(
        "= 'Active'",
        "SELECT 'active' FROM entries WHERE note ",
        ""
    ));
}

#[test]
fn explicit_word_thresholds_preserve_both_value_and_comparison() {
    let prefix = "-- Return rows whose numeric id is greater than one.\nSELECT note FROM public.session_review WHERE id ";
    for value in ["> 2", ">= 1", "< 1", "= 1", "<> 1"] {
        assert!(!grounded(value, prefix, " LIMIT 2;"), "{value}");
    }
    assert!(grounded("> 1", prefix, " LIMIT 2;"));
    for newline in ["\r", "\r\n"] {
        assert!(!grounded(
            "> 2",
            &prefix.replace('\n', newline),
            " LIMIT 2;"
        ));
        assert!(grounded("> 1", &prefix.replace('\n', newline), ""));
    }
    assert!(!grounded(
        "> 2",
        "-- Greater than one $unknown\nSELECT * FROM entries WHERE id ",
        " LIMIT 2;"
    ));
    assert!(grounded("> 1.0", prefix, ""));
    assert!(!grounded(">= (1)", prefix, ""));
    assert!(!grounded("> (1)", prefix, ""));
    assert!(!grounded(">=", prefix, " (1)"));
    assert!(grounded(
        ">= 10",
        "/* At least ten */ SELECT * FROM items WHERE count ",
        ""
    ));
    assert!(!grounded(
        "> 10",
        "/* At least ten */ SELECT * FROM items WHERE count ",
        ""
    ));
    for phrase in [
        "one hundred",
        "one point five",
        "half of one",
        "twenty-one",
        "negative one",
        "one tenth",
        "one hundred and one",
        "1,000",
        "1,5",
    ] {
        assert!(
            !grounded(
                "> 1",
                &format!("-- Greater than {phrase}\nSELECT * FROM items WHERE id "),
                ""
            ),
            "{phrase}"
        );
    }
}

#[test]
fn negated_comparisons_and_unicode_literals_keep_their_meaning() {
    for phrase in [
        "not greater than one",
        "no greater than one",
        "don't use more than one",
        "greater than one is not wanted",
    ] {
        assert!(
            !grounded(
                "> 1",
                &format!("-- {phrase}\nSELECT * FROM entries WHERE id "),
                ""
            ),
            "{phrase}"
        );
    }
    assert!(!grounded(
        "<= 1",
        "-- not greater than one\nSELECT * FROM entries WHERE id ",
        ""
    ));
    assert!(!grounded(
        ">= 1",
        "-- not less than one\nSELECT * FROM entries WHERE id ",
        ""
    ));
    assert!(!grounded(
        "< 1",
        "-- not less than one\nSELECT * FROM entries WHERE id ",
        ""
    ));
    assert!(grounded(
        "= 'Grüße'",
        "/* Use 'Grüße' */ SELECT * FROM entries WHERE note ",
        ""
    ));
    assert!(grounded("größe2", "SELECT ", " FROM entries;"));
    assert!(!grounded(
        "= '\\0061'",
        "SELECT U&'\\0061' FROM entries WHERE note ",
        ""
    ));
    assert!(grounded(
        "= U&'\\0061'",
        "SELECT U&'\\0061' FROM entries WHERE note ",
        ""
    ));
    assert!(!grounded(
        "= U&'d!0061t'",
        "SELECT U&'d!0061t' UESCAPE '!' FROM entries WHERE note ",
        ""
    ));
    assert!(grounded(
        "> -1",
        "-- Greater than -1\nSELECT * FROM entries WHERE id ",
        ""
    ));
    assert!(!grounded(
        "> 1",
        "-- Greater than -1\nSELECT * FROM entries WHERE id ",
        ""
    ));
}

#[test]
fn identifiers_and_parameters_do_not_become_numeric_evidence() {
    assert!(grounded("column2", "SELECT ", " FROM table2024;"));
    assert!(grounded("2", "SELECT c.column", " FROM table2024 c;"));
    assert!(grounded("\"column2\"", "SELECT ", " FROM table2024;"));
    assert!(grounded("= $2", "SELECT * FROM table2024 WHERE id ", ""));
    assert!(!grounded("> 2024", "SELECT * FROM table2024 WHERE id ", ""));
    assert!(!grounded(
        "> 1",
        "SELECT one, column1 FROM items WHERE id ",
        ""
    ));
    assert!(!grounded("0", "SELECT * FROM items WHERE id = 1", ""));
    assert!(!grounded(
        "=",
        "-- Greater than one\nSELECT * FROM items WHERE id >",
        " 1"
    ));
}
