namespace Costing.Domain.Common;

public interface IUnitOfWork
{
    // Saves every change made in the current use case in one transaction: an approval and what
    // it applies, an advance and its shares, are saved together or not at all.
    Task<int> SaveChangesAsync(CancellationToken cancellationToken = default);

    // Several saves as one: all of them stand, or none does. For a use case that needs what a first
    // save gives (a new add-on's number) before the rest can be written (its recipe linked to it).
    Task InTransactionAsync(Func<Task> work, CancellationToken cancellationToken = default);
}
