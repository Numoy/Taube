use crate::database::AppError;
use serde_json::Value;
use std::fs::File;
use std::io::{BufWriter, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const CONTENT_TYPES: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
    r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">"#,
    r#"<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>"#,
    r#"<Default Extension="xml" ContentType="application/xml"/>"#,
    r#"<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>"#,
    r#"<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#,
    r#"<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>"#,
    r#"</Types>"#,
);

const ROOT_RELS: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
    r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
    r#"<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>"#,
    r#"</Relationships>"#,
);

const WORKBOOK_RELS: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
    r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
    r#"<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>"#,
    r#"<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>"#,
    r#"</Relationships>"#,
);

const WORKBOOK_XML: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
    r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#,
    r#"<sheets><sheet name="Results" sheetId="1" r:id="rId1"/></sheets>"#,
    r#"</workbook>"#,
);

const STYLES_XML: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
    r#"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">"#,
    r#"<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>"#,
    r#"<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>"#,
    r#"<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>"#,
    r#"<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>"#,
    r#"<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>"#,
    r#"</styleSheet>"#,
);

const SHEET_HEADER: &str = concat!(
    r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#,
    r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#,
);

const SHEET_FOOTER: &str = "</sheetData></worksheet>";

pub(super) struct XlsxWriter {
    zip: ZipWriter<BufWriter<File>>,
    row_index: u64,
    bytes: u64,
}

impl XlsxWriter {
    pub(super) fn create(file: File, columns: &[String]) -> Result<Self, AppError> {
        let mut zip = ZipWriter::new(BufWriter::with_capacity(64 * 1024, file));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let mut bytes = 0u64;
        for (name, body) in [
            ("[Content_Types].xml", CONTENT_TYPES),
            ("_rels/.rels", ROOT_RELS),
            ("xl/_rels/workbook.xml.rels", WORKBOOK_RELS),
            ("xl/workbook.xml", WORKBOOK_XML),
            ("xl/styles.xml", STYLES_XML),
        ] {
            zip.start_file(name, options).map_err(zip_error)?;
            zip.write_all(body.as_bytes()).map_err(io_error)?;
            bytes += body.len() as u64;
        }
        zip.start_file("xl/worksheets/sheet1.xml", options)
            .map_err(zip_error)?;
        zip.write_all(SHEET_HEADER.as_bytes()).map_err(io_error)?;
        bytes += SHEET_HEADER.len() as u64;
        let mut writer = Self {
            zip,
            row_index: 1,
            bytes,
        };
        writer.write_header(columns)?;
        Ok(writer)
    }

    fn write_header(&mut self, columns: &[String]) -> Result<(), AppError> {
        let mut xml = String::from(r#"<row r="1">"#);
        for (index, column) in columns.iter().enumerate() {
            let reference = cell_reference(index, 1);
            xml.push_str(&format!(
                r#"<c r="{reference}" s="1" t="inlineStr"><is><t xml:space="preserve">"#
            ));
            push_xml_escaped(&mut xml, column);
            xml.push_str("</t></is></c>");
        }
        xml.push_str("</row>");
        self.zip.write_all(xml.as_bytes()).map_err(io_error)?;
        self.bytes += xml.len() as u64;
        self.row_index = 2;
        Ok(())
    }

    pub(super) fn write_row(&mut self, row: &[Value]) -> Result<u64, AppError> {
        let current = self.row_index;
        let mut xml = format!(r#"<row r="{current}">"#);
        for (index, value) in row.iter().enumerate() {
            match value {
                Value::Null => {}
                Value::Bool(flag) => {
                    let reference = cell_reference(index, current);
                    xml.push_str(&format!(
                        r#"<c r="{reference}" t="b"><v>{}</v></c>"#,
                        if *flag { 1 } else { 0 }
                    ));
                }
                Value::Number(number) => {
                    let text = number.to_string();
                    write_text_or_number(&mut xml, &cell_reference(index, current), &text);
                }
                Value::String(text) => {
                    write_text_or_number(&mut xml, &cell_reference(index, current), text);
                }
                other => {
                    let reference = cell_reference(index, current);
                    let text = other.to_string();
                    xml.push_str(&format!(
                        r#"<c r="{reference}" t="inlineStr"><is><t xml:space="preserve">"#
                    ));
                    push_xml_escaped(&mut xml, &text);
                    xml.push_str("</t></is></c>");
                }
            }
        }
        xml.push_str("</row>");
        self.zip.write_all(xml.as_bytes()).map_err(io_error)?;
        self.bytes += xml.len() as u64;
        self.row_index += 1;
        Ok(self.bytes)
    }

    pub(super) fn finish(mut self) -> Result<u64, AppError> {
        self.zip
            .write_all(SHEET_FOOTER.as_bytes())
            .map_err(io_error)?;
        let mut buffered = self.zip.finish().map_err(zip_error)?;
        buffered.flush().map_err(io_error)?;
        let file = buffered
            .into_inner()
            .map_err(|error| io_error(error.into_error()))?;
        file.sync_all().map_err(io_error)?;
        Ok(file.metadata().map_or(self.bytes, |meta| meta.len()))
    }
}

fn write_text_or_number(xml: &mut String, reference: &str, text: &str) {
    if is_safe_excel_number(text) {
        xml.push_str(&format!(r#"<c r="{reference}"><v>{text}</v></c>"#));
    } else {
        xml.push_str(&format!(
            r#"<c r="{reference}" t="inlineStr"><is><t xml:space="preserve">"#
        ));
        push_xml_escaped(xml, text);
        xml.push_str("</t></is></c>");
    }
}

fn is_safe_excel_number(text: &str) -> bool {
    if text.is_empty() || text.len() > 15 {
        return false;
    }
    let body = text.strip_prefix('-').unwrap_or(text);
    if body.is_empty() || (body.starts_with('0') && body.len() > 1 && !body.starts_with("0.")) {
        return false;
    }
    let mut dot = false;
    let mut digits = 0usize;
    for byte in body.bytes() {
        match byte {
            b'0'..=b'9' => digits += 1,
            b'.' if !dot => dot = true,
            _ => return false,
        }
    }
    digits > 0 && digits <= 15 && text.parse::<f64>().is_ok_and(f64::is_finite)
}

fn cell_reference(mut column: usize, row: u64) -> String {
    let mut letters = Vec::new();
    loop {
        letters.push((b'A' + (column % 26) as u8) as char);
        if column < 26 {
            break;
        }
        column = column / 26 - 1;
    }
    letters.reverse();
    let label: String = letters.into_iter().collect();
    format!("{label}{row}")
}

fn push_xml_escaped(output: &mut String, text: &str) {
    for ch in text.chars() {
        match ch {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            '"' => output.push_str("&quot;"),
            '\'' => output.push_str("&apos;"),
            '\t' | '\n' | '\r' => output.push(ch),
            c if (c as u32) < 0x20 => {}
            other => output.push(other),
        }
    }
}

fn zip_error(error: zip::result::ZipError) -> AppError {
    AppError::message(format!(
        "The XLSX export archive could not be written: {error}"
    ))
}

fn io_error(error: std::io::Error) -> AppError {
    AppError::message(format!(
        "The XLSX export file could not be written: {error}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn cell_references_and_safe_number_checks_match_ooxml_rules() {
        assert_eq!(cell_reference(0, 1), "A1");
        assert_eq!(cell_reference(25, 2), "Z2");
        assert_eq!(cell_reference(26, 3), "AA3");
        assert_eq!(cell_reference(701, 4), "ZZ4");
        assert!(is_safe_excel_number("42"));
        assert!(is_safe_excel_number("-3.14"));
        assert!(is_safe_excel_number("0.25"));
        assert!(!is_safe_excel_number("007"));
        assert!(!is_safe_excel_number("123456789012345678"));
        assert!(!is_safe_excel_number("1e5"));
        assert!(!is_safe_excel_number(""));
        assert!(
            zip_error(zip::result::ZipError::FileNotFound)
                .message
                .contains("XLSX")
        );
        assert!(
            io_error(std::io::Error::other("disk full"))
                .message
                .contains("disk full")
        );
    }

    #[test]
    fn writes_valid_ooxml_archive_with_escaped_values_and_types() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("out.xlsx");
        let file = File::create(&path).unwrap();
        let mut writer = XlsxWriter::create(
            file,
            &["id".into(), "name".into(), "active".into(), "meta".into()],
        )
        .unwrap();
        writer
            .write_row(&[
                Value::String("42".into()),
                Value::String("A & <B> \"C\"\x01".into()),
                Value::Bool(true),
                Value::Null,
            ])
            .unwrap();
        writer
            .write_row(&[
                Value::Number(serde_json::Number::from(7)),
                Value::String("007".into()),
                Value::Bool(false),
                serde_json::json!({"k": 1}),
            ])
            .unwrap();
        let bytes = writer.finish().unwrap();
        assert!(bytes > 0);
        let mut archive = zip::ZipArchive::new(File::open(&path).unwrap()).unwrap();
        let mut sheet = String::new();
        archive
            .by_name("xl/worksheets/sheet1.xml")
            .unwrap()
            .read_to_string(&mut sheet)
            .unwrap();
        assert!(sheet.contains(
            r#"<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">id</t></is></c>"#
        ));
        assert!(sheet.contains(r#"<c r="A2"><v>42</v></c>"#));
        assert!(sheet.contains("A &amp; &lt;B&gt; &quot;C&quot;"));
        assert!(sheet.contains(r#"<c r="C2" t="b"><v>1</v></c>"#));
        assert!(
            sheet.contains(
                r#"<c r="B3" t="inlineStr"><is><t xml:space="preserve">007</t></is></c>"#
            )
        );
    }
}
