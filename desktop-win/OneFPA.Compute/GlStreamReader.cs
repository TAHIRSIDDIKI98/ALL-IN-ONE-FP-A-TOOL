using System.Globalization;
using System.Text;
using System.Text.Json;
using DocumentFormat.OpenXml;
using DocumentFormat.OpenXml.Packaging;
using DocumentFormat.OpenXml.Spreadsheet;

namespace OneFPA.Compute;

/// <summary>
/// Streaming OpenXML general-ledger reader (<c>WI-0096B</c>, <c>DESK3</c>, <c>E10</c>, <c>E2</c>).
///
/// Parity contract with <c>core/montecarlo</c>/GL streaming on the server:
/// - rows are read forward-only via <see cref="OpenXmlReader"/>, never materialising a DOM row list;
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
    /// Only the first worksheet is read using forward-only SAX <see cref="OpenXmlReader"/> streaming.
    /// </summary>
    public static GlSummary ReadWorkbook(string path, int scale = 2)
    {
        using FileStream stream = File.OpenRead(path);
        return ReadStream(stream, scale);
    }

    public static GlSummary ReadStream(Stream stream, int scale = 2, bool includeRows = false)
    {
        if (scale < 0 || scale > 6)
        {
            throw new ArgumentOutOfRangeException(nameof(scale), "scale must be between 0 and 6");
        }

        using var workbook = SpreadsheetDocument.Open(stream, false);

        var sheets = workbook.WorkbookPart?.Workbook.Sheets?.Elements<Sheet>().ToList()
            ?? new List<Sheet>();

        if (sheets.Count == 0)
        {
            return new GlSummary(0, Format(0m, scale), Format(0m, scale), true, Array.Empty<string>(), Array.Empty<GlRow>());
        }

        string? relationshipId = sheets[0].Id?.Value;
        var worksheetPart = relationshipId is null
            ? null
            : workbook.WorkbookPart?.GetPartById(relationshipId) as WorksheetPart;

        SharedStringTable? sharedStrings = workbook.WorkbookPart?.SharedStringTablePart?.SharedStringTable;
        int rowCount = 0;
        HashSet<string> accountCodeSet = new HashSet<string>(StringComparer.Ordinal);
        List<string> accountCodes = new List<string>();
        List<GlRow>? materializedRows = includeRows ? new List<GlRow>() : null;
        decimal totalDebit = 0m;
        decimal totalCredit = 0m;

        if (worksheetPart is not null)
        {
            using OpenXmlReader reader = OpenXmlReader.Create(worksheetPart);
            bool headerSeen = false;
            List<string>? currentCells = null;

            while (reader.Read())
            {
                if (reader.ElementType == typeof(Row))
                {
                    if (reader.IsStartElement)
                    {
                        currentCells = new List<string>(5);
                    }
                    else if (reader.IsEndElement && currentCells is not null)
                    {
                        if (currentCells.Count > 0)
                        {
                            if (!headerSeen)
                            {
                                headerSeen = true;
                            }
                            else
                            {
                                string entryRef = Get(currentCells, 0);
                                string postingDate = Get(currentCells, 1);
                                string accountCode = Get(currentCells, 2);
                                string debitStr = NormaliseAmount(Get(currentCells, 3), scale);
                                string creditStr = NormaliseAmount(Get(currentCells, 4), scale);

                                rowCount++;
                                if (accountCode.Length > 0 && accountCodeSet.Add(accountCode))
                                {
                                    accountCodes.Add(accountCode);
                                }

                                totalDebit += decimal.Parse(debitStr, NumberStyles.Float, CultureInfo.InvariantCulture);
                                totalCredit += decimal.Parse(creditStr, NumberStyles.Float, CultureInfo.InvariantCulture);

                                if (materializedRows is not null)
                                {
                                    materializedRows.Add(new GlRow(entryRef, postingDate, accountCode, debitStr, creditStr));
                                }
                            }
                        }

                        currentCells = null;
                    }
                }
                else if (currentCells is not null && reader.ElementType == typeof(Cell) && reader.IsStartElement)
                {
                    if (reader.LoadCurrentElement() is Cell cell)
                    {
                        int colIndex = ResolveColumnIndex(cell.CellReference?.Value, currentCells.Count);
                        while (currentCells.Count <= colIndex)
                        {
                            currentCells.Add(string.Empty);
                        }

                        currentCells[colIndex] = ReadCellValue(sharedStrings, cell);
                    }
                }
            }
        }

        return new GlSummary(
            rowCount,
            Format(totalDebit, scale),
            Format(totalCredit, scale),
            totalDebit == totalCredit,
            accountCodes,
            materializedRows is not null ? materializedRows : Array.Empty<GlRow>());
    }

    /// <summary>
    /// Writes the general-ledger rows (Sheet 1, aligned 1:1 with <see cref="ReadWorkbook"/>) and
    /// summary metrics (Sheet 2) to a new <c>.xlsx</c> using streaming <see cref="OpenXmlWriter"/>.
    /// </summary>
    public static void WriteSummaryWorkbook(string path, GlSummary summary, string currency)
    {
        using var document = SpreadsheetDocument.Create(path, SpreadsheetDocumentType.Workbook);

        var workbookPart = document.AddWorkbookPart();
        workbookPart.Workbook = new Workbook();
        var sheets = workbookPart.Workbook.AppendChild(new Sheets());

        // Sheet 1: canonical GL rows matching ReadStream column contract.
        var rowsPart = workbookPart.AddNewPart<WorksheetPart>();
        sheets.Append(new Sheet
        {
            Id = workbookPart.GetIdOfPart(rowsPart),
            SheetId = 1,
            Name = "GL Rows",
        });

        using (OpenXmlWriter writer = OpenXmlWriter.Create(rowsPart))
        {
            writer.WriteStartElement(new Worksheet());
            writer.WriteStartElement(new SheetData());
            WriteInlineRow(writer, new[] { "entryRef", "postingDate", "accountCode", "debit", "credit" });
            foreach (GlRow row in summary.Rows)
            {
                WriteInlineRow(writer, new[] { row.EntryRef, row.PostingDate, row.AccountCode, row.Debit, row.Credit });
            }

            writer.WriteEndElement();
            writer.WriteEndElement();
        }

        // Sheet 2: summary projection metrics.
        var summaryPart = workbookPart.AddNewPart<WorksheetPart>();
        sheets.Append(new Sheet
        {
            Id = workbookPart.GetIdOfPart(summaryPart),
            SheetId = 2,
            Name = "GL Summary",
        });

        using (OpenXmlWriter writer = OpenXmlWriter.Create(summaryPart))
        {
            writer.WriteStartElement(new Worksheet());
            writer.WriteStartElement(new SheetData());
            WriteInlineRow(writer, new[] { "Metric", "Value" });
            WriteInlineRow(writer, new[] { "Currency", currency });
            WriteInlineRow(writer, new[] { "RowCount", summary.RowCount.ToString(CultureInfo.InvariantCulture) });
            WriteInlineRow(writer, new[] { "TotalDebit", summary.TotalDebit });
            WriteInlineRow(writer, new[] { "TotalCredit", summary.TotalCredit });
            WriteInlineRow(writer, new[] { "Balanced", summary.Balanced ? "true" : "false" });
            writer.WriteEndElement();
            writer.WriteEndElement();
        }

        workbookPart.Workbook.Save();
    }

    private static void WriteInlineRow(OpenXmlWriter writer, IEnumerable<string> values)
    {
        writer.WriteStartElement(new Row());
        foreach (string value in values)
        {
            writer.WriteElement(new Cell
            {
                DataType = CellValues.InlineString,
                InlineString = new InlineString(new Text(value)),
            });
        }

        writer.WriteEndElement();
    }

    private static string ReadCellValue(SharedStringTable? sharedStrings, Cell cell)
    {
        if (cell.DataType is not null && cell.DataType.Value == CellValues.InlineString)
        {
            return cell.InlineString?.Text?.Text ?? cell.InlineString?.InnerText ?? cell.InnerText;
        }

        string raw = cell.CellValue?.Text ?? string.Empty;
        if (cell.DataType is not null
            && cell.DataType.Value == CellValues.SharedString
            && int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out int index))
        {
            if (sharedStrings is not null && index >= 0 && index < sharedStrings.ChildElements.Count)
            {
                return sharedStrings.ChildElements[index].InnerText;
            }

            return raw;
        }

        return raw;
    }

    private static int ResolveColumnIndex(string? cellReference, int fallbackIndex)
    {
        if (string.IsNullOrWhiteSpace(cellReference))
        {
            return fallbackIndex;
        }

        int index = 0;
        bool hasLetters = false;
        foreach (char ch in cellReference)
        {
            if (ch >= 'A' && ch <= 'Z')
            {
                hasLetters = true;
                index = (index * 26) + (ch - 'A' + 1);
            }
            else if (ch >= 'a' && ch <= 'z')
            {
                hasLetters = true;
                index = (index * 26) + (ch - 'a' + 1);
            }
            else
            {
                break;
            }
        }

        return hasLetters && index > 0 ? index - 1 : fallbackIndex;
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
