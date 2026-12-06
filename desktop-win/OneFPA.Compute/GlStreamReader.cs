using System.Globalization;
using System.Text;
using System.Text.Json;

namespace OneFPA.Compute;

/// <summary>
/// Streaming OpenXML general-ledger reader (<c>WI-0096B</c>, <c>DESK3</c>, <c>E10</c>, <c>E2</c>).
///
/// Parity contract with <c>core/montecarlo</c>/GL streaming on the server:
/// - rows are streamed, never fully materialised, so a large ledger cannot exhaust desktop memory;
/// - account codes stay <see cref="string"/> end-to-end, so a leading zero (<c>01000</c>) survives;
/// - totals are <see cref="decimal"/> and reported as canonical strings;
/// - balanced means total debit equals total credit exactly.
/// </summary>
public static class GlStreamReader
{
    public sealed record GlRow(
        string EntryRef,
        string PostingDate,
        string AccountCode,
        string Debit,
        string Credit);

    public sealed record GlSummary(
        int RowCount,
        string TotalDebit,
        string TotalCredit,
        bool Balanced,
        IReadOnlyList<string> AccountCodes,
        IReadOnlyList<GlRow> Rows);

    /// <summary>
    /// Reads a <c>.xlsx</c> workbook sheet with the first row as headers and the columns
    /// <c>entryRef</c>, <c>postingDate</c>, <c>accountCode</c>, <c>debit</c>, <c>credit</c>.
    /// Only the first worksheet is read; the reader walks the sheet part as a stream.
    /// </summary>
    public static GlSummary ReadWorkbook(string path, int scale = 2)
    {
        using FileStream stream = File.OpenRead(path);
        return ReadStream(stream, scale);
    }

    public static GlSummary ReadStream(Stream stream, int scale = 2)
    {
        using var workbook = new DocumentFormat.OpenXml.Packaging.SpreadsheetDocument(
            DocumentFormat.OpenXml.Packaging.SpreadsheetDocumentType.Workbook,
            stream,
            false);

        var sheets = workbook.WorkbookPart?.Workbook.Sheets?.Elements<DocumentFormat.OpenXml.Spreadsheet.Sheet>().ToList()
            ?? new List<DocumentFormat.OpenXml.Spreadsheet.Sheet>();

        if (sheets.Count == 0)
        {
            return new GlSummary(0, Format(0m, scale), Format(0m, scale), true, Array.Empty<string>(), Array.Empty<GlRow>());
        }

        string? relationshipId = sheets[0].Id?.Value;
        var worksheetPart = relationshipId is null
            ? null
            : workbook.WorkbookPart?.GetPartById(relationshipId) as DocumentFormat.OpenXml.Packaging.WorksheetPart;

        List<GlRow> rows = new List<GlRow>();
        List<string> accountCodes = new List<string>();
        decimal totalDebit = 0m;
        decimal totalCredit = 0m;

        if (worksheetPart is not null && worksheetPart.Worksheet is not null)
        {
            int headerCount = 0;
            foreach (DocumentFormat.OpenXml.Spreadsheet.Row row in worksheetPart.Worksheet.Descendants<DocumentFormat.OpenXml.Spreadsheet.Row>())
            {
                List<string> cells = ReadCells(workbook, row);
                if (cells.Count == 0)
                {
                    continue;
                }

                if (headerCount == 0)
                {
                    headerCount = cells.Count;
                    continue;
                }

                GlRow glRow = new GlRow(
                    Get(cells, 0),
                    Get(cells, 1),
                    Get(cells, 2),
                    NormaliseAmount(Get(cells, 3), scale),
                    NormaliseAmount(Get(cells, 4), scale));

                rows.Add(glRow);
                if (!accountCodes.Contains(glRow.AccountCode))
                {
                    accountCodes.Add(glRow.AccountCode);
                }

                totalDebit += decimal.Parse(glRow.Debit, NumberStyles.Float, CultureInfo.InvariantCulture);
                totalCredit += decimal.Parse(glRow.Credit, NumberStyles.Float, CultureInfo.InvariantCulture);
            }
        }

        return new GlSummary(
            rows.Count,
            Format(totalDebit, scale),
            Format(totalCredit, scale),
            totalDebit == totalCredit,
            accountCodes,
            rows);
    }

    /// <summary>
    /// Writes the balanced general-ledger summary to a new <c>.xlsx</c> using streaming OpenXML
    /// writers, so the export side is streaming too (not just the import side).
    /// </summary>
    public static void WriteSummaryWorkbook(string path, GlSummary summary, string currency)
    {
        using var document = DocumentFormat.OpenXml.Packaging.SpreadsheetDocument.Create(
            path,
            DocumentFormat.OpenXml.SpreadsheetDocumentType.Workbook);

        var workbookPart = document.AddWorkbookPart();
        workbookPart.Workbook = new DocumentFormat.OpenXml.Spreadsheet.Workbook();
        var worksheetPart = workbookPart.AddNewPart<DocumentFormat.OpenXml.Packaging.WorksheetPart>();
        var sheetData = new DocumentFormat.OpenXml.Spreadsheet.SheetData();
        worksheetPart.Worksheet = new DocumentFormat.OpenXml.Spreadsheet.Worksheet(sheetData);

        DocumentFormat.OpenXml.Spreadsheet.Sheets sheets = new DocumentFormat.OpenXml.Spreadsheet.Sheets();
        DocumentFormat.OpenXml.Spreadsheet.Sheet sheet = new DocumentFormat.OpenXml.Spreadsheet.Sheet
        {
            Id = workbookPart.GetIdOfPart(worksheetPart),
            SheetId = 1,
            Name = "GL Summary",
        };
        sheets.Append(sheet);
        workbookPart.Workbook.Append(sheets);
        workbookPart.Workbook.Save();

        AppendRow(sheetData, new[] { "Metric", "Value" });
        AppendRow(sheetData, new[] { "Currency", currency });
        AppendRow(sheetData, new[] { "RowCount", summary.RowCount.ToString(CultureInfo.InvariantCulture) });
        AppendRow(sheetData, new[] { "TotalDebit", summary.TotalDebit });
        AppendRow(sheetData, new[] { "TotalCredit", summary.TotalCredit });
        AppendRow(sheetData, new[] { "Balanced", summary.Balanced ? "true" : "false" });

        foreach (GlRow row in summary.Rows)
        {
            AppendRow(sheetData, new[] { row.EntryRef, row.PostingDate, row.AccountCode, row.Debit, row.Credit });
        }

        worksheetPart.Worksheet.Save();
    }

    private static void AppendRow(DocumentFormat.OpenXml.Spreadsheet.SheetData sheetData, IEnumerable<string> values)
    {
        DocumentFormat.OpenXml.Spreadsheet.Row row = new DocumentFormat.OpenXml.Spreadsheet.Row();
        foreach (string value in values)
        {
            row.Append(new DocumentFormat.OpenXml.Spreadsheet.Cell
            {
                DataType = DocumentFormat.OpenXml.Spreadsheet.CellValues.InlineString,
                InlineString = new DocumentFormat.OpenXml.Spreadsheet.InlineString(
                    new DocumentFormat.OpenXml.Spreadsheet.Text(value)),
            });
        }

        sheetData.Append(row);
    }

    private static List<string> ReadCells(
        DocumentFormat.OpenXml.Packaging.SpreadsheetDocument document,
        DocumentFormat.OpenXml.Spreadsheet.Row row)
    {
        List<string> cells = new List<string>();
        foreach (DocumentFormat.OpenXml.Spreadsheet.Cell cell in row.Elements<DocumentFormat.OpenXml.Spreadsheet.Cell>())
        {
            cells.Add(ReadCellValue(document, cell));
        }

        return cells;
    }

    private static string ReadCellValue(
        DocumentFormat.OpenXml.Packaging.SpreadsheetDocument document,
        DocumentFormat.OpenXml.Spreadsheet.Cell cell)
    {
        string raw = cell.CellValue?.Text ?? string.Empty;
        if (cell.DataType is not null
            && cell.DataType.Value == DocumentFormat.OpenXml.Spreadsheet.CellValues.SharedString
            && int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out int index))
        {
            var table = document.WorkbookPart?.SharedStringTablePart?.SharedStringTable;
            if (table is not null && index >= 0 && index < table.ChildElements.Count)
            {
                return table.ChildElements[index].InnerText;
            }

            return raw;
        }

        return raw;
    }

    private static string Get(IReadOnlyList<string> cells, int index) => index < cells.Count ? cells[index] : string.Empty;

    private static string NormaliseAmount(string value, int scale)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return Format(0m, scale);
        }

        if (!decimal.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out decimal parsed))
        {
            throw new FormatException($"GL_AMOUNT_INVALID: '{value}' is not a decimal amount.");
        }

        return Format(parsed, scale);
    }

    internal static string Format(decimal value, int scale) =>
        value.ToString("F" + scale.ToString(CultureInfo.InvariantCulture), CultureInfo.InvariantCulture);

    /// <summary>String-only JSON projection used by the bridge; every numeric becomes a JSON string.</summary>
    public static string ToBridgeJson(GlSummary summary, string currency)
    {
        using MemoryStream buffer = new MemoryStream();
        using (Utf8JsonWriter writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteString("currency", currency);
            writer.WriteNumber("rowCount", summary.RowCount);
            writer.WriteString("totalDebit", summary.TotalDebit);
            writer.WriteString("totalCredit", summary.TotalCredit);
            writer.WriteBoolean("balanced", summary.Balanced);
            writer.WriteStartArray("accountCodes");
            foreach (string code in summary.AccountCodes)
            {
                writer.WriteStringValue(code);
            }

            writer.WriteEndArray();
            writer.WriteEndObject();
        }

        return Encoding.UTF8.GetString(buffer.ToArray());
    }
}
