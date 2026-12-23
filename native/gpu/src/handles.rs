//! A bounded, owning table for native resources exposed through integer handles.

use std::{error::Error, fmt, num::NonZeroU32};

const SLOT_BITS: u32 = 20;
const SLOT_MASK: u32 = (1 << SLOT_BITS) - 1;
const MAX_GENERATION: u16 = (1 << (u32::BITS - SLOT_BITS)) - 1;
/// Zero in the slot field is reserved, so one of the possible indices is unavailable.
pub const MAX_SLOTS: usize = SLOT_MASK as usize;

/// A handle encodes an index plus one and a nonzero generation. Its meaning is scoped to the
/// issuing arena. Send `raw()` across the ABI and validate its bit representation on receipt.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
#[repr(transparent)]
pub struct Handle(NonZeroU32);

impl Handle {
    pub fn from_raw(raw: u32) -> Result<Self, ArenaError> {
        let nonzero = NonZeroU32::new(raw).ok_or(ArenaError::MalformedHandle)?;
        if raw & SLOT_MASK == 0 || raw >> SLOT_BITS == 0 {
            return Err(ArenaError::MalformedHandle);
        }
        Ok(Self(nonzero))
    }

    pub fn raw(self) -> u32 {
        self.0.get()
    }

    fn new(index: usize, generation: u16) -> Self {
        // The arena's capacity and generation transitions establish both field bounds.
        let raw = (u32::from(generation) << SLOT_BITS) | (index as u32 + 1);
        Self(NonZeroU32::new(raw).expect("arena generates nonzero handles"))
    }

    fn index(self) -> usize {
        ((self.raw() & SLOT_MASK) - 1) as usize
    }

    fn generation(self) -> u16 {
        (self.raw() >> SLOT_BITS) as u16
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ArenaError {
    InvalidCapacity,
    MalformedHandle,
    StaleHandle,
    Exhausted,
    AllocationFailed,
}

impl fmt::Display for ArenaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidCapacity => "arena capacity is out of range",
            Self::MalformedHandle => "handle encoding is invalid",
            Self::StaleHandle => "handle has no live entry in this arena",
            Self::Exhausted => "arena has no available slots",
            Self::AllocationFailed => "arena could not allocate a slot",
        })
    }
}

impl Error for ArenaError {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ArenaStats {
    pub capacity: usize,
    pub allocated_slots: usize,
    pub live: usize,
    pub retired: usize,
}

enum SlotState<T> {
    Occupied(T),
    Free { next: Option<usize> },
    Retired,
}

struct Slot<T> {
    generation: u16,
    state: SlotState<T>,
}

/// Owns each inserted resource until a successful removal transfers it back to the caller.
/// Reuse invalidates the previous handle immediately. A slot is retired before its generation
/// could wrap, so an old raw handle cannot become valid again during this arena's lifetime.
pub struct Arena<T> {
    slots: Vec<Slot<T>>,
    free: Option<usize>,
    capacity: usize,
    live: usize,
    retired: usize,
}

impl<T> Arena<T> {
    pub fn new(capacity: usize) -> Result<Self, ArenaError> {
        if !(1..=MAX_SLOTS).contains(&capacity) {
            return Err(ArenaError::InvalidCapacity);
        }
        Ok(Self {
            slots: Vec::new(),
            free: None,
            capacity,
            live: 0,
            retired: 0,
        })
    }

    /// On failure, `value` is dropped. Its destructor still runs exactly once.
    pub fn insert(&mut self, value: T) -> Result<Handle, ArenaError> {
        let handle = if let Some(index) = self.free {
            let slot = &mut self.slots[index];
            let SlotState::Free { next } = slot.state else {
                unreachable!("arena free list contains a non-free slot");
            };
            self.free = next;
            slot.state = SlotState::Occupied(value);
            Handle::new(index, slot.generation)
        } else {
            if self.slots.len() == self.capacity {
                return Err(ArenaError::Exhausted);
            }
            self.slots
                .try_reserve(1)
                .map_err(|_| ArenaError::AllocationFailed)?;
            let handle = Handle::new(self.slots.len(), 1);
            self.slots.push(Slot {
                generation: 1,
                state: SlotState::Occupied(value),
            });
            handle
        };
        self.live += 1;
        Ok(handle)
    }

    pub fn get(&self, handle: Handle) -> Result<&T, ArenaError> {
        let slot = self
            .slots
            .get(handle.index())
            .ok_or(ArenaError::StaleHandle)?;
        match &slot.state {
            SlotState::Occupied(value) if slot.generation == handle.generation() => Ok(value),
            _ => Err(ArenaError::StaleHandle),
        }
    }

    pub fn get_mut(&mut self, handle: Handle) -> Result<&mut T, ArenaError> {
        let slot = self
            .slots
            .get_mut(handle.index())
            .ok_or(ArenaError::StaleHandle)?;
        match &mut slot.state {
            SlotState::Occupied(value) if slot.generation == handle.generation() => Ok(value),
            _ => Err(ArenaError::StaleHandle),
        }
    }

    pub fn remove(&mut self, handle: Handle) -> Result<T, ArenaError> {
        let index = handle.index();
        let slot = self.slots.get_mut(index).ok_or(ArenaError::StaleHandle)?;
        if slot.generation != handle.generation() || !matches!(slot.state, SlotState::Occupied(_)) {
            return Err(ArenaError::StaleHandle);
        }
        let SlotState::Occupied(value) = std::mem::replace(&mut slot.state, SlotState::Retired)
        else {
            unreachable!("validated arena slot must be occupied");
        };
        if slot.generation == MAX_GENERATION {
            self.retired += 1;
        } else {
            slot.generation += 1;
            slot.state = SlotState::Free { next: self.free };
            self.free = Some(index);
        }
        self.live -= 1;
        Ok(value)
    }

    pub fn stats(&self) -> ArenaStats {
        ArenaStats {
            capacity: self.capacity,
            allocated_slots: self.slots.len(),
            live: self.live,
            retired: self.retired,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, rc::Rc};

    #[test]
    fn encoding_rejects_reserved_fields() {
        for raw in [0, 1, SLOT_MASK, 1 << SLOT_BITS, !SLOT_MASK] {
            assert_eq!(Handle::from_raw(raw), Err(ArenaError::MalformedHandle));
        }
        let last = Handle::from_raw(u32::MAX).unwrap();
        assert_eq!(last.index(), MAX_SLOTS - 1);
        assert_eq!(last.generation(), MAX_GENERATION);
        assert_eq!(last.raw(), u32::MAX);
    }

    #[test]
    fn capacity_and_stale_lookup() {
        assert!(matches!(
            Arena::<()>::new(0),
            Err(ArenaError::InvalidCapacity)
        ));
        assert!(matches!(
            Arena::<()>::new(MAX_SLOTS + 1),
            Err(ArenaError::InvalidCapacity)
        ));
        let mut arena = Arena::new(2).unwrap();
        let first = arena.insert(1).unwrap();
        let second = arena.insert(2).unwrap();
        assert_eq!(arena.insert(3), Err(ArenaError::Exhausted));
        assert_eq!(arena.get(Handle::new(7, 1)), Err(ArenaError::StaleHandle));
        *arena.get_mut(first).unwrap() = 5;
        assert_eq!(arena.remove(first), Ok(5));
        assert_eq!(arena.get(first), Err(ArenaError::StaleHandle));
        assert_eq!(arena.get_mut(first), Err(ArenaError::StaleHandle));
        assert_eq!(arena.remove(first), Err(ArenaError::StaleHandle));
        let replacement = arena.insert(8).unwrap();
        assert_eq!(replacement.index(), first.index());
        assert_ne!(replacement, first);
        assert_eq!(arena.get(first), Err(ArenaError::StaleHandle));
        assert_eq!(arena.get(second), Ok(&2));
        assert_eq!(arena.get(replacement), Ok(&8));
        assert_eq!(arena.stats().allocated_slots, 2);
        assert_eq!(arena.stats().live, 2);
    }

    #[test]
    fn repeated_reuse_does_not_grow_the_arena_and_retires_on_exhaustion() {
        let mut arena = Arena::new(2).unwrap();
        let first = Handle::new(0, 1);
        for generation in 1..=MAX_GENERATION {
            let handle = arena.insert(generation).unwrap();
            assert_eq!(handle.index(), 0);
            assert_eq!(handle.generation(), generation);
            assert_eq!(arena.stats().allocated_slots, 1);
            assert_eq!(arena.remove(handle), Ok(generation));
            assert_eq!(arena.get(first), Err(ArenaError::StaleHandle));
        }
        assert_eq!(arena.stats().retired, 1);
        let replacement = arena.insert(10).unwrap();
        assert_eq!(replacement.index(), 1);
        assert_eq!(arena.insert(11), Err(ArenaError::Exhausted));
        assert_eq!(arena.get(first), Err(ArenaError::StaleHandle));
    }

    struct CountDrop(Rc<Cell<usize>>);
    impl Drop for CountDrop {
        fn drop(&mut self) {
            self.0.set(self.0.get() + 1);
        }
    }

    #[test]
    fn owners_drop_once_on_removal_failure_and_arena_drop() {
        let drops = Rc::new(Cell::new(0));
        let mut arena = Arena::new(1).unwrap();
        let handle = arena.insert(CountDrop(drops.clone())).unwrap();
        assert!(matches!(
            arena.insert(CountDrop(drops.clone())),
            Err(ArenaError::Exhausted)
        ));
        assert_eq!(drops.get(), 1);
        let removed = arena.remove(handle).unwrap();
        assert!(matches!(arena.remove(handle), Err(ArenaError::StaleHandle)));
        assert_eq!(drops.get(), 1);
        drop(removed);
        assert_eq!(drops.get(), 2);
        arena.insert(CountDrop(drops.clone())).unwrap();
        drop(arena);
        assert_eq!(drops.get(), 3);
    }
}
