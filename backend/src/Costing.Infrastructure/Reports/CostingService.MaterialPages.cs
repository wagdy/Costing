using Costing.Application.Common;
using Costing.Domain.RawMaterials;
using Microsoft.EntityFrameworkCore;

namespace Costing.Infrastructure.Reports;

// Raw materials a category and a page at a time (the Raw materials screen): the directory it opens
// on (each category with how many materials and what their stock is worth), then the page of the
// category, the search or the filters chosen, never the whole list.

public sealed record MaterialCategorySummary(Guid Id, string Name, int Count, decimal StockValue, int NeedReorder);

public sealed record MaterialDirectory(int Total, decimal StockValue, IReadOnlyList<MaterialCategorySummary> Categories);

// Units and Stations: how many there are of each in the category and search chosen (before the unit
// and station filters), for the filters' counts. A station by its id; "" for none, with no shared
// station to fall to.
public sealed record MaterialPage(
    IReadOnlyList<MaterialCostDto> Items, int Total, int Page, int PageSize, decimal StockValue,
    IReadOnlyDictionary<string, int> Units, IReadOnlyDictionary<string, int> Stations);

// Which materials: of a category (none: all), counted in a unit, under a station ("(no-station)":
// none at all, as the screen's filter names it), matching a search.
public sealed record MaterialFilter(Guid? CategoryId = null, UnitOfMeasure? Unit = null, string? Station = null, string? Search = null);

public sealed partial class CostingService
{
    public const string NoStation = "(no-station)";

    public async Task<MaterialDirectory> GetMaterialDirectoryAsync(CancellationToken cancellationToken)
    {
        var all = await GetMaterialsAsync(cancellationToken);
        var categories = all.GroupBy(m => m.CategoryId)
            .Select(g => new MaterialCategorySummary(g.Key, g.First().Category ?? "General", g.Count(), Money(g.Sum(m => m.StockValue ?? 0)),
                g.Count(m => m.QuantityOnHand <= m.ReorderLevel)))
            .OrderBy(c => c.Name, Comparer<string>.Create(ListOrder.Text))
            .ToList();
        return new MaterialDirectory(all.Count, Money(all.Sum(m => m.StockValue ?? 0)), categories);
    }

    public async Task<MaterialPage> GetMaterialPageAsync(MaterialFilter filter, string? sort, bool descending, int? page, int? pageSize,
        CancellationToken cancellationToken)
    {
        var (scoped, matching) = await MatchingMaterialsAsync(filter, cancellationToken);
        var sorted = ListOrder.Sort(matching, m => MaterialKey(m, sort), descending, m => m.Name);
        var paged = Paging.Of(sorted, page, pageSize);
        return new MaterialPage(paged.Items, paged.Total, paged.Page, paged.PageSize, Money(matching.Sum(m => m.StockValue ?? 0)),
            scoped.Items.GroupBy(m => m.Unit.ToString()).ToDictionary(g => g.Key, g => g.Count()),
            scoped.Items.GroupBy(m => scoped.StationOf(m.KitchenStationId)).ToDictionary(g => g.Key, g => g.Count()));
    }

    // Every material the filter finds, by id alone: what a change to "every one shown" changes.
    public async Task<IReadOnlyList<Guid>> GetMaterialIdsAsync(MaterialFilter filter, CancellationToken cancellationToken) =>
        (await MatchingMaterialsAsync(filter, cancellationToken)).Matching.Select(m => m.Id).ToList();

    private sealed record ScopedMaterials(IReadOnlyList<MaterialCostDto> Items, Func<Guid?, string> StationOf);

    private async Task<(ScopedMaterials Scoped, List<MaterialCostDto> Matching)> MatchingMaterialsAsync(MaterialFilter filter, CancellationToken cancellationToken)
    {
        var all = await GetMaterialsAsync(cancellationToken);
        // A material with no station of its own is under the shared station, as the screens count it.
        var stations = await db.KitchenStations.AsNoTracking().ToListAsync(cancellationToken);
        var known = stations.Select(s => s.Id).ToHashSet();
        var shared = stations.FirstOrDefault(s => s.IsShared)?.Id;
        string StationOf(Guid? id) => (id is { } own && known.Contains(own) ? own : shared)?.ToString() ?? string.Empty;

        var scoped = all.Where(m => (filter.CategoryId is not { } category || m.CategoryId == category)
            && SmartSearch.Matches(filter.Search, m.Name, m.Code, m.Category)).ToList();
        var station = filter.Station?.Trim();
        var matching = scoped.Where(m => (filter.Unit is not { } unit || m.Unit == unit)
            && (string.IsNullOrEmpty(station) || (station == NoStation ? StationOf(m.KitchenStationId) == string.Empty
                : string.Equals(StationOf(m.KitchenStationId), station, StringComparison.OrdinalIgnoreCase)))).ToList();
        return (new ScopedMaterials(scoped, StationOf), matching);
    }

    // The screen's sorts: by name, category, cost, stock, value, or those to reorder first.
    private static IComparable? MaterialKey(MaterialCostDto m, string? sort) => sort switch
    {
        "category" => m.Category ?? "General",
        "cost" => m.CostPerPurchaseUnit,
        "stock" => m.QuantityOnHand,
        "value" => m.StockValue,
        "reorder" => m.QuantityOnHand <= m.ReorderLevel ? 0 : 1,
        _ => m.Name,
    };
}
