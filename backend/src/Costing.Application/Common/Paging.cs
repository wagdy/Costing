using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Costing.Application.Common;

// A long list a page at a time: the rows of the page asked for, how many there are in all, and
// which page of what size this is. The screens never hold the whole list.
public sealed record Paged<T>(IReadOnlyList<T> Items, int Total, int Page, int PageSize)
{
    public int Pages => PageSize <= 0 ? 0 : (Total + PageSize - 1) / PageSize;
}

public static class Paging
{
    public const int DefaultPageSize = 25;
    public const int MaxPageSize = 200;

    // The page asked for, kept to a real one: the first for none, the last when past it.
    public static Paged<T> Of<T>(IReadOnlyList<T> all, int? page, int? pageSize)
    {
        var size = Math.Clamp(pageSize ?? DefaultPageSize, 1, MaxPageSize);
        var pages = Math.Max(1, (all.Count + size - 1) / size);
        var number = Math.Clamp(page ?? 1, 1, pages);
        return new Paged<T>(all.Skip((number - 1) * size).Take(size).ToList(), all.Count, number, size);
    }
}

// How the lists are searched on the server: the same way the screens search them
// (frontend/src/app/features/shared/smart-search.ts), so a name found there is found here.
public static partial class SmartSearch
{
    // Text as a search compares it: lower case, without accents; Arabic with its alefs as one (أ إ آ
    // ٱ → ا), taa marbuta as haa, alef maqsura as yaa, no tashkeel or tatweel; Arabic-Indic digits as
    // Western ones; runs of space as one.
    public static string Searchable(object? value)
    {
        var text = value switch
        {
            null => string.Empty,
            IFormattable formattable => formattable.ToString(null, CultureInfo.InvariantCulture),
            _ => value.ToString() ?? string.Empty,
        };
        if (text.Length == 0)
            return text;
        var builder = new StringBuilder(text.Length);
        foreach (var c in text.Normalize(NormalizationForm.FormKD))
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) == UnicodeCategory.NonSpacingMark && c is (>= '̀' and <= 'ͯ'))
                continue;
            switch (c)
            {
                case >= '٠' and <= '٩':
                    builder.Append((char)('0' + (c - '٠')));
                    break;
                case >= '۰' and <= '۹':
                    builder.Append((char)('0' + (c - '۰')));
                    break;
                // Tashkeel and tatweel: not letters.
                case (>= 'ً' and <= 'ٰ') or 'ٟ' or 'ـ':
                    break;
                case 'أ' or 'إ' or 'آ' or 'ٱ':
                    builder.Append('ا');
                    break;
                case 'ة':
                    builder.Append('ه');
                    break;
                case 'ى':
                    builder.Append('ي');
                    break;
                default:
                    builder.Append(char.ToLowerInvariant(c));
                    break;
            }
        }
        return Spaces().Replace(builder.ToString(), " ").Trim();
    }

    // Whether every word typed is in one of the fields, in any order. Nothing typed finds everything.
    public static bool Matches(string? needle, params object?[] fields)
    {
        var words = Searchable(needle).Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (words.Length == 0)
            return true;
        var haystack = string.Join(' ', fields.Select(Searchable));
        return words.All(word => haystack.Contains(word, StringComparison.Ordinal));
    }

    [GeneratedRegex(@"\s+")]
    private static partial Regex Spaces();
}

// Two values in a list's order: text as a reader sorts it (case and accents aside, 2 before 10),
// numbers by size; nothing (null) last either way.
public static class ListOrder
{
    private static readonly CompareOptions TextOptions = TextComparison();

    public static int Text(string? a, string? b) =>
        string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)
            ? string.IsNullOrEmpty(a) == string.IsNullOrEmpty(b) ? 0 : string.IsNullOrEmpty(a) ? 1 : -1
            : CultureInfo.InvariantCulture.CompareInfo.Compare(a, b, TextOptions);

    // Sorted by the key asked for, that way, nothing for the key last; then by the tiebreak, up.
    public static List<T> Sort<T>(IEnumerable<T> items, Func<T, IComparable?> key, bool descending, Func<T, string?> tiebreak)
    {
        var list = items.ToList();
        list.Sort((x, y) =>
        {
            var (a, b) = (key(x), key(y));
            int compared;
            if (a is null || b is null)
                compared = a is null == b is null ? 0 : a is null ? 1 : -1;
            else if (a is string s && b is string t)
                compared = (descending ? -1 : 1) * Text(s, t);
            else
                compared = (descending ? -1 : 1) * a.CompareTo(b);
            return compared != 0 ? compared : Text(tiebreak(x), tiebreak(y));
        });
        return list;
    }

    // Numbers in text as numbers where the runtime can (.NET 10 with full globalization).
    private static CompareOptions TextComparison()
    {
        const CompareOptions plain = CompareOptions.IgnoreCase | CompareOptions.IgnoreNonSpace;
        try
        {
            var numeric = plain | CompareOptions.NumericOrdering;
            _ = CultureInfo.InvariantCulture.CompareInfo.Compare("a2", "a10", numeric);
            return numeric;
        }
        catch (Exception ex) when (ex is ArgumentException or PlatformNotSupportedException)
        {
            return plain;
        }
    }
}
