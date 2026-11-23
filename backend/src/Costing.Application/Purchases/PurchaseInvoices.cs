using MediatR;
using Costing.Domain.Common;
using Costing.Application.Approvals;
using Costing.Application.Common;
using Costing.Application.RawMaterials;
using Costing.Application.Treasury;
using Costing.Domain.Approvals;
using Costing.Domain.Categories;
using Costing.Domain.Expenses;
using Costing.Domain.Purchases;
using Costing.Domain.RawMaterials;
using Costing.Domain.StockMovements;
using Costing.Domain.Suppliers;
using Costing.Domain.Treasury;
using Costing.Application.Books;
using Costing.Application.Company;

namespace Costing.Application.Purchases;

// Supplier invoices, entered in two steps: saved as a draft while the lines are typed and checked
// (and the paper photographed), then posted, which takes the stock in. InvoiceId is made by the
// till. Staff names are set by the API from who is signed in.

public sealed record PurchaseAttachmentDto(string FileName, string ContentType, int Bytes, DateTime AttachedAtUtc, string? AttachedBy);

// Material: the line's name, the material's or the expense's. Unit is the material's own; an
// expense line has none. Category: what the item is filed under now.
public sealed record PurchaseInvoiceLineDto(
    Guid? RawMaterialId,
    string Material,
    UnitOfMeasure? Unit,
    decimal EnteredQuantity,
    string UnitLabel,
    decimal UnitSize,
    decimal Quantity,
    decimal? Cost,
    PurchaseItemType ItemType,
    Guid? ExpenseItemId,
    Guid? CategoryId,
    string? Category,
    string? CategoryAr,
    // Cost is after every discount: the line as written (LineTotal), less its own (Discount) and
    // its share of the invoice's (DiscountShare).
    decimal? LineTotal = null,
    decimal Discount = 0,
    decimal DiscountShare = 0);

public sealed record PurchaseInvoiceDto(
    Guid Id,
    PurchaseInvoiceStatus Status,
    Guid? SupplierId,
    string? SupplierName,
    string? SupplierInvoiceNumber,
    DateOnly? InvoiceDate,
    DateTime CreatedAtUtc,
    string CreatedBy,
    DateTime? PostedAtUtc,
    string? PostedBy,
    decimal Total,
    PurchaseAttachmentDto? Attachment,
    IReadOnlyList<PurchaseInvoiceLineDto> Lines,
    // What went into stock, and what was expenses: Total split.
    decimal InventoryTotal,
    decimal ExpenseTotal,
    DateTime? VoidedAtUtc = null,
    string? VoidedBy = null,
    PurchasePaymentMethod? PaymentMethod = null,
    DateOnly? RevenueDate = null,
    InvoicePaymentStatus PaymentStatus = InvoicePaymentStatus.NotPosted,
    // A correction: the invoice it corrects; and on that one, the invoice that corrected it.
    Guid? RevisionOf = null,
    Guid? ReplacedBy = null,
    // Total is what is paid: the lines as written (Subtotal), less their own discounts
    // (LineDiscounts) and the invoice's (Discount).
    decimal Subtotal = 0,
    decimal LineDiscounts = 0,
    decimal Discount = 0,
    // The purchase order it delivers: a draft's set against it item by item (the 3-way match), a
    // posted one's named. AwaitingApproval: its posting waits for a manager to sign off what is over the order.
    PurchaseOrderMatchDto? PurchaseOrder = null,
    bool AwaitingApproval = false,
    // Where it is put away; none: the branch's main store.
    Guid? LocationId = null);

// What an invoice's lines are named and filed under, read together for a DTO; with Receiver, the
// purchase order it delivers too.
internal sealed record InvoiceReading(
    IRawMaterialRepository Materials,
    IExpenseItemRepository Expenses,
    IPurchaseCategoryRepository Categories,
    ISupplierRepository Suppliers,
    ISafeTransactionRepository Safe,
    IApprovalRequestRepository Requests,
    PurchaseOrderReceiver? Receiver = null)
{
    public async Task<PurchaseInvoiceDto> DtoAsync(PurchaseInvoice invoice, CancellationToken cancellationToken)
    {
        var materialIds = invoice.Lines.Where(l => l.RawMaterialId is not null).Select(l => l.RawMaterialId!.Value).Distinct().ToList();
        var materials = materialIds.Count == 0
            ? new Dictionary<Guid, RawMaterial>()
            : (await Materials.GetByIdsAsync(materialIds, cancellationToken)).ToDictionary(m => m.Id);
        var expenseIds = invoice.Lines.Where(l => l.ExpenseItemId is not null).Select(l => l.ExpenseItemId!.Value).Distinct().ToList();
        var expenses = expenseIds.Count == 0
            ? new Dictionary<Guid, ExpenseItem>()
            : (await Expenses.GetByIdsAsync(expenseIds, cancellationToken)).ToDictionary(e => e.Id);
        var categories = invoice.Lines.Count == 0
            ? new Dictionary<Guid, PurchaseCategory>()
            : (await Categories.GetAllAsync(cancellationToken)).ToDictionary(c => c.Id);
        var supplier = invoice.SupplierId is { } id ? await Suppliers.GetByIdAsync(id, cancellationToken) : null;
        var awaiting = invoice.Status == PurchaseInvoiceStatus.Draft
            && await Requests.GetPendingForAsync(invoice.Id, cancellationToken) is { Module: ApprovalModule.PurchaseInvoice, Action: ApprovalAction.Create };
        PurchaseOrderMatchDto? order = null;
        if (Receiver is not null && invoice.PurchaseOrderId is not null)
        {
            try
            {
                if (await Receiver.OrderOfAsync(invoice, cancellationToken) is { } po)
                    order = await Receiver.MatchDtoAsync(
                        po, invoice, invoice.Status == PurchaseInvoiceStatus.Draft ? await Receiver.MatchAsync(po, invoice, cancellationToken) : null,
                        cancellationToken);
            }
            catch (Exception error) when (error is DomainException or NotFoundException)
            {
                // Its supplier changed since: shown without the order, which posting refuses.
            }
        }
        return Dto(invoice, materials, expenses, categories, supplier) with
        {
            PaymentStatus = await InvoicePayments.StatusAsync(invoice, Safe, Requests, cancellationToken),
            PurchaseOrder = order,
            LocationId = invoice.LocationId,
            AwaitingApproval = awaiting,
        };
    }

    public static PurchaseInvoiceDto Dto(
        PurchaseInvoice invoice,
        IReadOnlyDictionary<Guid, RawMaterial> materials,
        IReadOnlyDictionary<Guid, ExpenseItem> expenses,
        IReadOnlyDictionary<Guid, PurchaseCategory> categories,
        Supplier? supplier) => new(
        invoice.Id, invoice.Status, invoice.SupplierId, supplier?.Name, invoice.SupplierInvoiceNumber, invoice.InvoiceDate,
        invoice.CreatedAtUtc, invoice.CreatedBy, invoice.PostedAtUtc, invoice.PostedBy, invoice.Total,
        invoice.HasAttachment
            ? new PurchaseAttachmentDto(invoice.AttachmentFileName!, invoice.AttachmentContentType!, invoice.AttachmentBytes ?? 0, invoice.AttachedAtUtc!.Value, invoice.AttachedBy)
            : null,
        invoice.Lines.Select(l => Line(l, materials, expenses, categories)).ToList(),
        invoice.InventoryTotal,
        invoice.ExpenseTotal,
        invoice.VoidedAtUtc,
        invoice.VoidedBy,
        invoice.PaymentMethod,
        invoice.RevenueDate,
        RevisionOf: invoice.RevisionOf,
        ReplacedBy: invoice.ReplacedBy,
        Subtotal: invoice.Subtotal,
        LineDiscounts: invoice.LineDiscounts,
        Discount: invoice.Discount);

    private static PurchaseInvoiceLineDto Line(
        PurchaseInvoiceLine l,
        IReadOnlyDictionary<Guid, RawMaterial> materials,
        IReadOnlyDictionary<Guid, ExpenseItem> expenses,
        IReadOnlyDictionary<Guid, PurchaseCategory> categories)
    {
        if (l.ItemType == PurchaseItemType.Expense)
        {
            var expense = expenses.GetValueOrDefault(l.ExpenseItemId!.Value);
            var category = expense is null ? null : categories.GetValueOrDefault(expense.CategoryId);
            return new PurchaseInvoiceLineDto(
                null, expense?.Name ?? "A removed expense", null, l.EnteredQuantity, l.UnitLabel, l.UnitSize, l.Quantity, l.Cost,
                l.ItemType, l.ExpenseItemId, category?.Id, category?.Name, category?.NameAr, l.LineTotal, l.Discount, l.DiscountShare);
        }

        var material = materials.GetValueOrDefault(l.RawMaterialId!.Value);
        var filed = material is null ? null : categories.GetValueOrDefault(material.CategoryId);
        return new PurchaseInvoiceLineDto(
            l.RawMaterialId, material?.Name ?? "A removed material", material?.Unit ?? UnitOfMeasure.Piece, l.EnteredQuantity, l.UnitLabel,
            l.UnitSize, l.Quantity, l.Cost, l.ItemType, null, filed?.Id, filed?.Name, filed?.NameAr, l.LineTotal, l.Discount, l.DiscountShare);
    }
}

public sealed record PurchaseInvoiceSummaryDto(
    Guid Id,
    PurchaseInvoiceStatus Status,
    Guid? SupplierId,
    string? SupplierName,
    string? SupplierInvoiceNumber,
    DateOnly? InvoiceDate,
    DateTime CreatedAtUtc,
    string CreatedBy,
    DateTime? PostedAtUtc,
    string? PostedBy,
    decimal Total,
    int Lines,
    // Null while no paper is attached.
    string? AttachmentFileName,
    decimal InventoryTotal,
    decimal ExpenseTotal,
    DateTime? VoidedAtUtc = null,
    string? VoidedBy = null,
    PurchasePaymentMethod? PaymentMethod = null,
    DateOnly? RevenueDate = null,
    InvoicePaymentStatus PaymentStatus = InvoicePaymentStatus.NotPosted,
    Guid? PurchaseOrderId = null);

// Posted invoices newest first, or the drafts.
// Those of a status; within a period (From–To, by the paper's date) when one is given, as the
// invoices list asks (a month at a time), so it never reads the whole history.
public sealed record GetPurchaseInvoicesQuery(PurchaseInvoiceStatus Status, DateOnly? From = null, DateOnly? To = null)
    : IRequest<IReadOnlyList<PurchaseInvoiceSummaryDto>>;

internal sealed class GetPurchaseInvoicesQueryHandler(
    IPurchaseInvoiceRepository invoices, ISupplierRepository suppliers, ISafeTransactionRepository safe, IApprovalRequestRepository requests,
    ICurrentBranch branch, IBusinessCalendar calendar)
    : IRequestHandler<GetPurchaseInvoicesQuery, IReadOnlyList<PurchaseInvoiceSummaryDto>>
{
    public async Task<IReadOnlyList<PurchaseInvoiceSummaryDto>> Handle(GetPurchaseInvoicesQuery request, CancellationToken cancellationToken)
    {
        // Archived ones too: an invoice keeps showing who it was from.
        var names = (await suppliers.GetAllAsync(cancellationToken)).ToDictionary(s => s.Id, s => s.Name);
        // The branch's own, when the company has several.
        if (request.From is { } f && request.To is { } t && f > t)
            throw new DomainException("The period ends before it starts. · الفترة تنتهي قبل أن تبدأ.");
        var found = request.From is { } from && request.To is { } to
            ? await invoices.GetByStatusAsync(request.Status, from, to, calendar.Bounds(from).FromUtc, calendar.Bounds(to).ToUtc, cancellationToken)
            : await invoices.GetByStatusAsync(request.Status, cancellationToken);
        var listed = await branch.NarrowAsync(found, cancellationToken);
        var paid = await safe.PaidInvoicesAsync(listed.Select(i => i.Id).ToList(), cancellationToken);
        var pending = (await requests.GetPendingAsync(cancellationToken)).Where(r => r.Module == ApprovalModule.Treasury).Select(r => r.RecordId).ToHashSet();
        return listed
            .OrderByDescending(i => i.PostedAtUtc ?? i.CreatedAtUtc)
            .Select(i => new PurchaseInvoiceSummaryDto(
                i.Id, i.Status, i.SupplierId, i.SupplierId is { } id ? names.GetValueOrDefault(id) : null,
                i.SupplierInvoiceNumber, i.InvoiceDate, i.CreatedAtUtc, i.CreatedBy,
                i.PostedAtUtc, i.PostedBy, i.Total, i.Lines.Count, i.AttachmentFileName, i.InventoryTotal, i.ExpenseTotal, i.VoidedAtUtc, i.VoidedBy,
                i.PaymentMethod, i.RevenueDate, InvoicePayments.StatusOf(i, paid.Contains(i.Id), pending.Contains(i.Id)), i.PurchaseOrderId))
            .ToList();
    }
}

public sealed record GetPurchaseInvoiceQuery(Guid InvoiceId) : IRequest<PurchaseInvoiceDto?>;

internal sealed class GetPurchaseInvoiceQueryHandler(
    IPurchaseInvoiceRepository invoices,
    IRawMaterialRepository materials,
    IExpenseItemRepository expenses,
    IPurchaseCategoryRepository categories,
    ISupplierRepository suppliers,
    ISafeTransactionRepository safe,
    IApprovalRequestRepository requests,
    PurchaseOrderReceiver receiver) : IRequestHandler<GetPurchaseInvoiceQuery, PurchaseInvoiceDto?>
{
    public async Task<PurchaseInvoiceDto?> Handle(GetPurchaseInvoiceQuery request, CancellationToken cancellationToken) =>
        await invoices.GetByIdAsync(request.InvoiceId, cancellationToken) is { } invoice
            ? await new InvoiceReading(materials, expenses, categories, suppliers, safe, requests, receiver).DtoAsync(invoice, cancellationToken)
            : null;
}

// Step one: the invoice as entered, kept as a draft. Created on its first save. Discount: the
// invoice's own (خصم الفاتورة), off what its lines come to after theirs.
public sealed record SavePurchaseInvoiceCommand(
    Guid InvoiceId,
    Guid? SupplierId,
    string? SupplierInvoiceNumber,
    DateOnly? InvoiceDate,
    IReadOnlyList<PurchaseInvoiceLineEntry> Lines,
    string StaffName = "",
    PurchasePaymentMethod? PaymentMethod = null,
    DateOnly? RevenueDate = null,
    decimal Discount = 0,
    // The purchase order it delivers, and whether it closes it with what came (no backorder).
    Guid? PurchaseOrderId = null,
    bool ClosesPurchaseOrder = false,
    // Where it is put away; none: the branch's main store.
    Guid? LocationId = null) : IRequest<PurchaseInvoiceDto>, IBooksEntry
{
    IEnumerable<DateOnly?> IBooksEntry.BooksDays => [InvoiceDate, RevenueDate];
}

// The checks and the recording of an invoice as entered, for a draft saved on its own and for each
// invoice of a daily batch alike. Tracked, for the caller to save.
internal sealed class InvoiceRecorder(
    IPurchaseInvoiceRepository invoices, IRawMaterialRepository materials, IExpenseItemRepository expenses, ISupplierRepository suppliers,
    Stock.StockPlaces places)
{
    public async Task<PurchaseInvoice> RecordAsync(SavePurchaseInvoiceCommand request, CancellationToken cancellationToken)
    {
        var invoice = await invoices.GetByIdAsync(request.InvoiceId, cancellationToken);
        if (invoice is null)
            invoices.Add(invoice = new PurchaseInvoice(request.InvoiceId, request.StaffName));
        await FillAsync(invoice, request, invoice, cancellationToken);
        invoice.ReceiveAt(await places.CheckAsync(request.LocationId, cancellationToken));
        return invoice;
    }

    // A posted invoice's correction, as a new invoice: tracked to be posted (track), or only built
    // and checked, for a request that waits for a manager. What the original had (a material,
    // expense or supplier archived since) stays allowed on it.
    public async Task<PurchaseInvoice> CorrectionAsync(
        PurchaseInvoice original, SavePurchaseInvoiceCommand request, bool track, CancellationToken cancellationToken)
    {
        if (await invoices.GetByIdAsync(request.InvoiceId, cancellationToken) is not null)
            throw new DomainException("That correction has been entered already.");
        var invoice = new PurchaseInvoice(request.InvoiceId, request.StaffName);
        invoice.Corrects(original);
        await FillAsync(invoice, request, original, cancellationToken);
        // Put away where the invoice it replaces was.
        invoice.ReceiveAt(original.LocationId);
        if (track)
            invoices.Add(invoice);
        return invoice;
    }

    // keep: the invoice whose materials, expenses and supplier may stay although archived since.
    private async Task FillAsync(PurchaseInvoice invoice, SavePurchaseInvoiceCommand request, PurchaseInvoice keep, CancellationToken cancellationToken)
    {
        // A draft can be saved before its lines, to attach its paper first.
        var materialIds = request.Lines
            .Where(l => l.ItemType == PurchaseItemType.Inventory && l.RawMaterialId is not null)
            .Select(l => l.RawMaterialId!.Value)
            .ToList();
        var onInvoice = materialIds.Count == 0
            ? new Dictionary<Guid, RawMaterial>()
            : await materials.GetRequiredByIdsAsync(materialIds, cancellationToken);
        if (onInvoice.Values.FirstOrDefault(m => m.IsPrepItem) is { } made)
            throw new DomainException($"{made.Name} is made in the kitchen, not bought: make it with a production order.");

        // A material deleted since stays on a draft that already had it, but goes on no other.
        var drafted = keep.Lines.Select(l => l.RawMaterialId).ToHashSet();
        if (onInvoice.Values.FirstOrDefault(m => m.IsArchived && !drafted.Contains(m.Id)) is { } archivedMaterial)
            throw new DomainException($"{archivedMaterial.Name} has been deleted from the raw materials.");

        // An archived expense stays on a draft that already had it, but is not put on another.
        var expenseIds = request.Lines.Where(l => l.ItemType == PurchaseItemType.Expense && l.ExpenseItemId is not null)
            .Select(l => l.ExpenseItemId!.Value).Distinct().ToList();
        if (expenseIds.Count > 0)
        {
            var found = (await expenses.GetByIdsAsync(expenseIds, cancellationToken)).ToDictionary(e => e.Id);
            if (expenseIds.Any(id => !found.ContainsKey(id)))
                throw new DomainException("An expense on this invoice is no longer on the list. Choose it again, or add it.");
            var already = keep.Lines.Select(l => l.ExpenseItemId).ToHashSet();
            if (found.Values.FirstOrDefault(e => e.IsArchived && !already.Contains(e.Id)) is { } archived)
                throw new DomainException($"{archived.Name} is archived. Restore it on the Expense items tab to put it on an invoice again.");
        }

        // An archived supplier stays on a draft that already had it, but is not put on another.
        if (request.SupplierId is { } supplierId && supplierId != keep.SupplierId)
        {
            var supplier = await suppliers.GetByIdAsync(supplierId, cancellationToken)
                ?? throw new DomainException("That supplier is no longer on the list. Choose it again, or add it.");
            if (supplier.IsArchived)
                throw new DomainException($"{supplier.Name} is archived. Restore it on the Suppliers tab to invoice it again.");
        }

        invoice.Record(
            request.SupplierId, request.SupplierInvoiceNumber, request.InvoiceDate, request.Lines, request.PaymentMethod, request.RevenueDate,
            request.Discount);
        // A correction keeps the order of the invoice it corrects.
        if (invoice.RevisionOf is null)
            invoice.Delivers(request.PurchaseOrderId, request.ClosesPurchaseOrder);
    }
}

internal sealed class SavePurchaseInvoiceCommandHandler(
    InvoiceRecorder recorder,
    IRawMaterialRepository materials,
    IExpenseItemRepository expenses,
    IPurchaseCategoryRepository categories,
    ISupplierRepository suppliers,
    ISafeTransactionRepository safe,
    IApprovalRequestRepository requests,
    PurchaseOrderReceiver receiver,
    IUnitOfWork unitOfWork) : IRequestHandler<SavePurchaseInvoiceCommand, PurchaseInvoiceDto>
{
    public async Task<PurchaseInvoiceDto> Handle(SavePurchaseInvoiceCommand request, CancellationToken cancellationToken)
    {
        // Waiting for a manager to sign off what is over its order: kept as it was asked about.
        await requests.EnsureNotPendingAsync(request.InvoiceId, cancellationToken);
        var invoice = await recorder.RecordAsync(request, cancellationToken);
        if (await receiver.OrderOfAsync(invoice, cancellationToken) is { } order)
            PurchaseOrderReceiver.EnsureReceivable(order, invoice);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return await new InvoiceReading(materials, expenses, categories, suppliers, safe, requests, receiver).DtoAsync(invoice, cancellationToken);
    }
}

// Step two: confirmed, the stock goes in and the average costs move; expense lines are recorded
// as they are, touching no stock. Its payment is settled as chosen: on credit, owed to the
// supplier; in cash, paid for a manager and asked of one for anyone else (the stock is in either
// way). Posting again, after an answer was lost, returns the posted invoice and changes nothing.
public sealed record PostPurchaseInvoiceCommand(Guid InvoiceId, string StaffName = "", string StaffId = "", bool CanApprove = true)
    : IRequest<PurchaseInvoiceDto>, IRetryOnConflict, IBooksEntry;

// Posting an invoice: its stock in and its payment settled, for an invoice posted on its own and for
// each invoice of a daily batch alike. Tracked, for the caller to save.
internal sealed class InvoicePoster(
    IRawMaterialRepository materials,
    IStockMovementRepository movements,
    IApprovalRequestRepository requests,
    TreasuryWriter treasury,
    PurchaseOrderReceiver receiver)
{
    // Posted: its stock in, its payment settled, and what it brought counted on its purchase order.
    public async Task PostAsync(PurchaseInvoice invoice, string staffName, string staffId, bool canApprove, CancellationToken cancellationToken)
    {
        var order = await receiver.OrderOfAsync(invoice, cancellationToken);
        if (order is not null)
            PurchaseOrderReceiver.EnsureReceivable(order, invoice);
        var materialIds = invoice.Lines.Where(l => l.RawMaterialId is not null).Select(l => l.RawMaterialId!.Value).ToList();
        IReadOnlyDictionary<Guid, RawMaterial> byId = materialIds.Count == 0
            ? new Dictionary<Guid, RawMaterial>()
            : await materials.GetRequiredByIdsAsync(materialIds, cancellationToken);
        foreach (var movement in invoice.Post(byId, staffName))
            movements.Add(movement);
        await treasury.SettleAsync(invoice, Guid.NewGuid(), staffId, staffName, canApprove, requests, cancellationToken);
        if (order is not null)
            await receiver.PostedAsync(invoice, order, staffName, cancellationToken);
    }

    // Posted now; or, for anyone who may not approve, an invoice against a purchase order billed
    // above its prices or bringing more than was left to come (ThreeWayMatch) is asked of a manager
    // instead: it stays a draft, its stock out and the average costs as they were, until a manager
    // signs the differences off. Returns the request when it was asked.
    public async Task<ApprovalRequest?> PostOrAskAsync(PurchaseInvoice invoice, string staffName, string staffId, bool canApprove, CancellationToken cancellationToken)
    {
        if (await requests.GetPendingForAsync(invoice.Id, cancellationToken) is { Module: ApprovalModule.PurchaseInvoice, Action: ApprovalAction.Create } waiting)
            return waiting;
        if (!canApprove && await receiver.OrderOfAsync(invoice, cancellationToken) is { } order)
        {
            invoice.EnsurePostable();
            PurchaseOrderReceiver.EnsureReceivable(order, invoice);
            var match = await receiver.MatchAsync(order, invoice, cancellationToken);
            if (match.NeedsApproval)
            {
                await requests.EnsureNotPendingAsync(invoice.Id, cancellationToken);
                var (summary, changes) = await receiver.DescribeAsync(order, invoice, match, cancellationToken);
                var asked = ApprovalRequest.AskToChange(
                    Guid.NewGuid(), ApprovalModule.PurchaseInvoice, ApprovalAction.Create, invoice.Id, summary, changes,
                    ApprovalPayload.Write(new PostAgainstOrder(invoice.Id, order.Id)), null, staffId, staffName);
                requests.Add(asked);
                return asked;
            }
        }
        await PostAsync(invoice, staffName, staffId, canApprove, cancellationToken);
        return null;
    }
}

internal sealed class PostPurchaseInvoiceCommandHandler(
    IPurchaseInvoiceRepository invoices,
    IRawMaterialRepository materials,
    IExpenseItemRepository expenses,
    IPurchaseCategoryRepository categories,
    ISupplierRepository suppliers,
    ISafeTransactionRepository safe,
    IApprovalRequestRepository requests,
    InvoicePoster poster,
    PurchaseOrderReceiver receiver,
    IUnitOfWork unitOfWork) : IRequestHandler<PostPurchaseInvoiceCommand, PurchaseInvoiceDto>
{
    public async Task<PurchaseInvoiceDto> Handle(PostPurchaseInvoiceCommand request, CancellationToken cancellationToken)
    {
        var reading = new InvoiceReading(materials, expenses, categories, suppliers, safe, requests, receiver);
        var invoice = await invoices.GetRequiredAsync(request.InvoiceId, cancellationToken);
        if (invoice.Status == PurchaseInvoiceStatus.Posted)
            return await reading.DtoAsync(invoice, cancellationToken);

        // Over its purchase order, anyone else's waits for a manager: AwaitingApproval says so.
        await poster.PostOrAskAsync(invoice, request.StaffName, request.StaffId, request.CanApprove, cancellationToken);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return await reading.DtoAsync(invoice, cancellationToken);
    }
}

public sealed record DiscardPurchaseInvoiceCommand(Guid InvoiceId) : IRequest;

internal sealed class DiscardPurchaseInvoiceCommandHandler(IPurchaseInvoiceRepository invoices, IApprovalRequestRepository requests, IUnitOfWork unitOfWork)
    : IRequestHandler<DiscardPurchaseInvoiceCommand>
{
    public async Task Handle(DiscardPurchaseInvoiceCommand request, CancellationToken cancellationToken)
    {
        // Already gone: a retry of a discard that worked.
        if (await invoices.GetByIdAsync(request.InvoiceId, cancellationToken) is not { } invoice)
            return;
        if (invoice.Status == PurchaseInvoiceStatus.Posted)
            throw new DomainException("A posted invoice stays: it is the record of what came in.");
        await requests.EnsureNotPendingAsync(invoice.Id, cancellationToken);

        invoices.Remove(invoice);
        await unitOfWork.SaveChangesAsync(cancellationToken);
    }
}

// The paper: a photo or scan of the invoice. A draft is made for it if there is none yet.
public sealed record AttachPurchaseInvoiceFileCommand(Guid InvoiceId, string FileName, string ContentType, byte[] Content, string StaffName = "")
    : IRequest<PurchaseInvoiceDto>;

internal sealed class AttachPurchaseInvoiceFileCommandHandler(
    IPurchaseInvoiceRepository invoices,
    IPurchaseAttachmentStore attachments,
    IRawMaterialRepository materials,
    IExpenseItemRepository expenses,
    IPurchaseCategoryRepository categories,
    ISupplierRepository suppliers,
    ISafeTransactionRepository safe,
    IApprovalRequestRepository requests,
    IUnitOfWork unitOfWork) : IRequestHandler<AttachPurchaseInvoiceFileCommand, PurchaseInvoiceDto>
{
    public async Task<PurchaseInvoiceDto> Handle(AttachPurchaseInvoiceFileCommand request, CancellationToken cancellationToken)
    {
        var invoice = await invoices.GetByIdAsync(request.InvoiceId, cancellationToken);
        if (invoice is null)
            invoices.Add(invoice = new PurchaseInvoice(request.InvoiceId, request.StaffName));

        if (!UploadedFile.LooksLike(request.ContentType, request.Content))
            throw new DomainException("That file is not the photo or PDF it says it is.");
        invoice.Attach(request.FileName, request.ContentType, request.Content.Length, request.StaffName);
        attachments.Put(invoice.Id, request.Content);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return await new InvoiceReading(materials, expenses, categories, suppliers, safe, requests).DtoAsync(invoice, cancellationToken);
    }
}

public sealed record PurchaseAttachmentFile(string FileName, string ContentType, byte[] Content);

public sealed record GetPurchaseInvoiceAttachmentQuery(Guid InvoiceId) : IRequest<PurchaseAttachmentFile?>;

internal sealed class GetPurchaseInvoiceAttachmentQueryHandler(IPurchaseInvoiceRepository invoices, IPurchaseAttachmentStore attachments)
    : IRequestHandler<GetPurchaseInvoiceAttachmentQuery, PurchaseAttachmentFile?>
{
    public async Task<PurchaseAttachmentFile?> Handle(GetPurchaseInvoiceAttachmentQuery request, CancellationToken cancellationToken)
    {
        if (await invoices.GetByIdAsync(request.InvoiceId, cancellationToken) is not { HasAttachment: true } invoice)
            return null;
        return await attachments.GetAsync(invoice.Id, cancellationToken) is { } content
            ? new PurchaseAttachmentFile(invoice.AttachmentFileName!, invoice.AttachmentContentType!, content)
            : null;
    }
}
