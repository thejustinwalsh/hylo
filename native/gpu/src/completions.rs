//! Ticket ownership between asynchronous native producers and a polling host.

use std::{error::Error, fmt};

use crate::handles::{Arena, ArenaError, ArenaStats, Handle};

/// Completion tickets have their own namespace, separate from resource handles.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
#[repr(transparent)]
pub struct Ticket(Handle);

impl Ticket {
    pub fn from_raw(raw: u32) -> Result<Self, CompletionError> {
        Ok(Self(Handle::from_raw(raw)?))
    }

    pub fn raw(self) -> u32 {
        self.0.raw()
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompletionError {
    Arena(ArenaError),
    AlreadySettled,
    Cancelled,
}

impl From<ArenaError> for CompletionError {
    fn from(error: ArenaError) -> Self {
        Self::Arena(error)
    }
}

impl fmt::Display for CompletionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Arena(error) => error.fmt(f),
            Self::AlreadySettled => f.write_str("completion has already settled"),
            Self::Cancelled => f.write_str("completion has been cancelled"),
        }
    }
}

impl Error for CompletionError {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Settlement {
    /// A result is available to be taken once.
    Ready,
    /// The consumer cancelled. The producer's result and pending ownership have been dropped.
    Discarded,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Cancellation {
    /// The consumer may finish cancellation now. The ticket remains occupied until settlement.
    AwaitingProducer,
    /// Settlement had already occurred. Its unconsumed result was dropped and the slot released.
    ReleasedReady,
}

enum Entry<P, R> {
    Pending { retained: P, cancelled: bool },
    Ready(R),
}

/// Holds pending ownership (`P`) until the native producer settles a ticket. The consumer may
/// cancel immediately, but only the producer's settlement drops pending resources and frees a
/// cancelled slot. A live ready result (`R`, including an error result if the caller chooses a
/// `Result` type) is taken at most once. Dropping the table is only safe once external producers
/// can no longer reference its pending resources.
///
/// Callers serialize access, for example by owning the table on the host event loop or by locking
/// it at an eventual ABI boundary. No callback thread synchronization is built into the table.
pub struct Completions<P, R> {
    entries: Arena<Entry<P, R>>,
}

impl<P, R> Completions<P, R> {
    pub fn new(capacity: usize) -> Result<Self, CompletionError> {
        Ok(Self {
            entries: Arena::new(capacity)?,
        })
    }

    pub fn begin(&mut self, retained: P) -> Result<Ticket, CompletionError> {
        Ok(Ticket(self.entries.insert(Entry::Pending {
            retained,
            cancelled: false,
        })?))
    }

    /// A callback can settle a pending ticket once. On stale or duplicate input, the new result
    /// is dropped without modifying an existing completion. On cancellation, pending ownership
    /// stays alive until this operation and the new result is discarded.
    pub fn settle(&mut self, ticket: Ticket, result: R) -> Result<Settlement, CompletionError> {
        match self.entries.get(ticket.0)? {
            Entry::Ready(_) => return Err(CompletionError::AlreadySettled),
            Entry::Pending {
                cancelled: true, ..
            } => {
                let Entry::Pending { retained, .. } = self.entries.remove(ticket.0)? else {
                    unreachable!("validated completion must be pending");
                };
                // Pending ownership is preserved throughout cancellation. Dropping a successful
                // result also disposes any native owner it held.
                drop(retained);
                drop(result);
                return Ok(Settlement::Discarded);
            }
            Entry::Pending {
                cancelled: false, ..
            } => {}
        }
        let Entry::Pending { retained, .. } =
            std::mem::replace(self.entries.get_mut(ticket.0)?, Entry::Ready(result))
        else {
            unreachable!("validated completion must be pending");
        };
        // The producer no longer needs its pending ownership.
        drop(retained);
        Ok(Settlement::Ready)
    }

    /// Retires a ready result and transfers ownership of it to the polling consumer.
    /// Pending work has no result. Cancelled work cannot be consumed again.
    pub fn take(&mut self, ticket: Ticket) -> Result<Option<R>, CompletionError> {
        match self.entries.get(ticket.0)? {
            Entry::Pending {
                cancelled: false, ..
            } => return Ok(None),
            Entry::Pending {
                cancelled: true, ..
            } => return Err(CompletionError::Cancelled),
            Entry::Ready(_) => {}
        }
        let Entry::Ready(result) = self.entries.remove(ticket.0)? else {
            unreachable!("validated completion must be ready");
        };
        Ok(Some(result))
    }

    /// Accepts cancellation once. Pending producers need not acknowledge cancellation separately;
    /// their ordinary settlement eventually releases the entry. This avoids reuse while a native
    /// callback can still carry the ticket.
    pub fn cancel(&mut self, ticket: Ticket) -> Result<Cancellation, CompletionError> {
        match self.entries.get_mut(ticket.0)? {
            Entry::Pending { cancelled, .. } => {
                if *cancelled {
                    return Err(CompletionError::Cancelled);
                }
                *cancelled = true;
                Ok(Cancellation::AwaitingProducer)
            }
            Entry::Ready(_) => {
                drop(self.entries.remove(ticket.0)?);
                Ok(Cancellation::ReleasedReady)
            }
        }
    }

    pub fn stats(&self) -> ArenaStats {
        self.entries.stats()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, rc::Rc};

    #[derive(Debug)]
    struct CountDrop(Rc<Cell<usize>>);
    impl CountDrop {
        fn new(counter: &Rc<Cell<usize>>) -> Self {
            Self(Rc::clone(counter))
        }
    }
    impl Drop for CountDrop {
        fn drop(&mut self) {
            self.0.set(self.0.get() + 1);
        }
    }

    #[test]
    fn settlement_returns_exactly_once() {
        let pending_drops = Rc::new(Cell::new(0));
        let result_drops = Rc::new(Cell::new(0));
        let mut tickets = Completions::new(1).unwrap();
        let ticket = tickets.begin(CountDrop::new(&pending_drops)).unwrap();
        assert!(tickets.take(ticket).unwrap().is_none());
        assert_eq!(pending_drops.get(), 0);
        assert_eq!(
            tickets.settle(ticket, CountDrop::new(&result_drops)),
            Ok(Settlement::Ready)
        );
        assert_eq!(pending_drops.get(), 1);
        assert_eq!(
            tickets.settle(ticket, CountDrop::new(&result_drops)),
            Err(CompletionError::AlreadySettled)
        );
        assert_eq!(result_drops.get(), 1);
        let original = tickets.take(ticket).unwrap().unwrap();
        assert_eq!(result_drops.get(), 1);
        assert!(matches!(
            tickets.take(ticket),
            Err(CompletionError::Arena(ArenaError::StaleHandle))
        ));
        drop(original);
        assert_eq!(result_drops.get(), 2);
        assert_eq!(tickets.stats().live, 0);
    }

    #[test]
    fn cancellation_preserves_pending_owner_until_producer_settles() {
        let pending_drops = Rc::new(Cell::new(0));
        let result_drops = Rc::new(Cell::new(0));
        let mut tickets = Completions::new(1).unwrap();
        let ticket = tickets.begin(CountDrop::new(&pending_drops)).unwrap();
        assert_eq!(tickets.cancel(ticket), Ok(Cancellation::AwaitingProducer));
        assert_eq!(tickets.cancel(ticket), Err(CompletionError::Cancelled));
        assert!(matches!(
            tickets.take(ticket),
            Err(CompletionError::Cancelled)
        ));
        assert_eq!(pending_drops.get(), 0);
        assert_eq!(tickets.stats().live, 1);
        assert_eq!(
            tickets.begin(CountDrop::new(&pending_drops)),
            Err(CompletionError::Arena(ArenaError::Exhausted))
        );
        assert_eq!(pending_drops.get(), 1); // Only the rejected new owner has been dropped.
        assert_eq!(
            tickets.settle(ticket, CountDrop::new(&result_drops)),
            Ok(Settlement::Discarded)
        );
        assert_eq!(pending_drops.get(), 2);
        assert_eq!(result_drops.get(), 1);
        assert_eq!(tickets.stats().live, 0);
        let replacement = tickets.begin(CountDrop::new(&pending_drops)).unwrap();
        assert_ne!(ticket, replacement);
        assert_eq!(
            tickets.settle(ticket, CountDrop::new(&result_drops)),
            Err(CompletionError::Arena(ArenaError::StaleHandle))
        );
        assert_eq!(result_drops.get(), 2);
        assert!(tickets.take(replacement).unwrap().is_none());
    }

    #[test]
    fn cancellation_after_settlement_releases_result() {
        let pending_drops = Rc::new(Cell::new(0));
        let result_drops = Rc::new(Cell::new(0));
        let mut tickets = Completions::new(1).unwrap();
        let ticket = tickets.begin(CountDrop::new(&pending_drops)).unwrap();
        tickets
            .settle(ticket, CountDrop::new(&result_drops))
            .unwrap();
        assert_eq!(pending_drops.get(), 1);
        assert_eq!(result_drops.get(), 0);
        assert_eq!(tickets.cancel(ticket), Ok(Cancellation::ReleasedReady));
        assert_eq!(result_drops.get(), 1);
        assert_eq!(tickets.stats().live, 0);
        assert_eq!(
            tickets.cancel(ticket),
            Err(CompletionError::Arena(ArenaError::StaleHandle))
        );
    }
}
