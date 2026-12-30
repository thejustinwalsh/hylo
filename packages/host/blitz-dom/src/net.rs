//! A fault in Blitz or Vello may cost a picture, but not the app. A panic would end the app, as
//! nothing above the C functions can catch it. A stack that overflows still ends it.

use std::{
    any::Any,
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
    panic::{AssertUnwindSafe, catch_unwind, set_hook, take_hook},
    sync::Once,
    time::{Duration, Instant},
};

/// How long a layer that cannot be painted keeps its last picture, though its scene changes. A
/// try after a panic needs a new renderer, which is too slow for every frame.
const REST: Duration = Duration::from_secs(1);

thread_local! {
    static INSIDE: Cell<bool> = const { Cell::new(false) };
    static PLACE: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Runs what may panic, for one document.
#[derive(Default)]
pub struct Net {
    reported: HashSet<String>,
    /// By layer, when to try again.
    resting: HashMap<usize, Instant>,
    /// Set after a panic, as nobody knows in what state the renderer is.
    stale: bool,
}

/// Rust prints each panic, so a fault in every frame would fill the console.
pub fn keep_place() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let others = take_hook();
        set_hook(Box::new(move |info| {
            if !INSIDE.get() {
                return others(info);
            }
            let place = info.location().map(|it| {
                let file = it.file().rsplit(['/', '\\']).next().unwrap_or_default();
                format!(" ({file}:{})", it.line())
            });
            PLACE.set(place.unwrap_or_default());
        }));
    });
}

fn message(panic: &(dyn Any + Send)) -> &str {
    let text = panic.downcast_ref::<String>().map(String::as_str);
    text.or_else(|| panic.downcast_ref::<&str>().copied()).unwrap_or("unknown fault")
}

/// What a function of the C ABI may give back after a panic: 0, false or null.
///
/// # Safety
/// All zeros must be a value of the type.
pub unsafe trait Nothing {}
unsafe impl Nothing for () {}
unsafe impl Nothing for bool {}
unsafe impl Nothing for u32 {}
unsafe impl Nothing for u64 {}
unsafe impl Nothing for i32 {}
unsafe impl Nothing for usize {}
unsafe impl Nothing for f32 {}
unsafe impl Nothing for f64 {}
unsafe impl<T> Nothing for *const T {}

/// Run a function of the C ABI. After a panic the page may miss a part of the change.
pub fn guard<T: Nothing>(dom: *mut crate::Dom, work: impl FnOnce() -> T) -> T {
    inside(work).unwrap_or_else(|panic| {
        // SAFETY: see the note above the `api` macro.
        let net = unsafe { &mut (*dom).net };
        net.say(format!("A change or a question to the page failed: {panic}"));
        // SAFETY: see `Nothing`.
        unsafe { std::mem::zeroed() }
    })
}

/// Returns the message of a panic, which the hook of `keep_place` does not print.
fn inside<T>(work: impl FnOnce() -> T) -> Result<T, String> {
    let before = INSIDE.replace(true);
    let result = catch_unwind(AssertUnwindSafe(work));
    INSIDE.set(before);
    result.map_err(|panic| format!("{}{}", message(&*panic), PLACE.take()))
}

impl Net {
    /// Say it once, and not more than 20 different ones: some have a number that changes.
    fn say(&mut self, fault: String) {
        if self.reported.len() < 20 && self.reported.insert(fault.clone()) {
            eprintln!("{fault}");
        }
    }

    fn report(&mut self, fault: &str) {
        self.say(format!("The page was not painted, and keeps its last picture: {fault}"));
    }

    /// Returns `None` after a panic.
    pub fn catch<T>(&mut self, work: impl FnOnce() -> T) -> Option<T> {
        inside(work).map_err(|panic| self.report(&panic)).ok()
    }

    /// Paint a layer. After a panic, try once more with a new renderer. If that fails too, it is
    /// the fault of the scene. `painter` is `None` when no new one could be made.
    pub fn paint<P, E: ToString>(
        &mut self,
        layer: usize,
        painter: &mut Option<P>,
        renew: impl Fn() -> P,
        mut paint: impl FnMut(&mut P) -> Result<(), E>,
    ) -> bool {
        loop {
            let new = self.stale || painter.is_none();
            if new {
                let old = painter.take();
                *painter = self.catch(|| {
                    drop(old);
                    renew()
                });
                self.stale = false;
            }
            let Some(usable) = painter else { break };
            match self.catch(|| paint(usable)) {
                Some(Ok(())) => {
                    self.resting.remove(&layer);
                    return true;
                }
                Some(Err(error)) => {
                    self.report(&error.to_string());
                    break;
                }
                None => self.stale = true,
            }
            if new {
                break;
            }
        }
        self.resting.insert(layer, Instant::now() + REST);
        false
    }

    pub fn rests(&self, layer: usize) -> bool {
        self.resting.get(&layer).is_some_and(|until| Instant::now() < *until)
    }

    /// Whether a layer rested long enough, and `changed` since.
    pub fn is_due(&self, changed: &[bool]) -> bool {
        let is =
            |(layer, _): (&usize, _)| changed.get(*layer) == Some(&true) && !self.rests(*layer);
        self.resting.iter().any(is)
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::*;

    thread_local! {
        /// Makes `Painter` panic when it paints.
        pub static FAULT: Cell<bool> = const { Cell::new(false) };
    }

    #[test]
    fn a_panic_costs_one_new_renderer_and_then_a_rest() {
        type Painted = Result<(), String>;
        let mut net = Net::default();
        let made = Cell::new(0);
        let renew = || made.set(made.get() + 1);
        let mut painter = Some(());
        // The renderer was at fault, and the new one paints.
        let old_is_bad = |_: &mut ()| -> Painted {
            assert!(made.get() > 0);
            Ok(())
        };
        assert!(net.paint(0, &mut painter, renew, old_is_bad));
        assert_eq!(made.get(), 1);
        assert!(!net.rests(0));
        // The scene is at fault.
        let bad = |_: &mut ()| -> Painted { panic!("bad scene") };
        assert!(!net.paint(0, &mut painter, renew, bad));
        assert_eq!(made.get(), 2);
        assert!(net.rests(0) && !net.rests(1));
        assert!(net.reported.iter().any(|it| it.contains(": bad scene (net.rs:")));
        // Another layer goes on, with a renderer that saw no panic.
        let good = |_: &mut ()| -> Painted { Ok(()) };
        assert!(net.paint(1, &mut painter, renew, good));
        assert_eq!(made.get(), 3);
        assert!(!net.paint(0, &mut painter, renew, bad));
        assert_eq!((made.get(), net.reported.len()), (4, 2));
        // An error leaves the renderer in order.
        assert!(net.paint(1, &mut painter, renew, good));
        let made_before = made.get();
        assert!(!net.paint(0, &mut painter, renew, |_| Err("too large")));
        assert!(net.paint(1, &mut painter, renew, good));
        assert_eq!(made.get(), made_before);
        // No renderer can be made.
        net.stale = true;
        assert!(!net.paint(0, &mut painter, || panic!("no device"), good));
        assert!(painter.is_none());
        assert!(net.paint(0, &mut painter, renew, good));
    }

    const SIDE: u32 = 64;
    struct Page(*mut Dom, Vec<u8>, f64);
    impl Page {
        fn new(html: &str) -> Self {
            let dom = unsafe { dom_new(html.as_ptr(), html.len(), [].as_ptr(), 0, SIDE, SIDE, 1.) };
            Self(dom, vec![0; (SIDE * SIDE * 4) as usize], 0.)
        }
        fn style(&self, id: &str, style: &str) {
            unsafe {
                let node = dom_by_id(self.0, id.as_ptr(), id.len());
                dom_set_attribute(self.0, node, "style".as_ptr(), 5, style.as_ptr(), style.len());
            }
        }
        /// Whether the picture changed, and the color in the middle.
        fn frame(&mut self) -> (bool, [u8; 4]) {
            self.2 += 16.;
            let mut backdrop = backdrop::Backdrop::NONE;
            let out = self.1.as_mut_ptr();
            let changed = unsafe {
                dom_paint(self.0, self.2) > 0
                    && dom_layer(self.0, 0, &mut backdrop, out, self.1.len())
            };
            let middle = (SIDE * (SIDE / 2) + SIDE / 2) as usize * 4;
            (changed, self.1[middle..middle + 4].try_into().unwrap())
        }
    }
    impl Drop for Page {
        fn drop(&mut self) {
            unsafe { dom_free(self.0) };
        }
    }
    const RED: [u8; 4] = [255, 0, 0, 255];
    const BLUE: [u8; 4] = [0, 0, 255, 255];
    const LIME: [u8; 4] = [0, 255, 0, 255];

    #[test]
    fn a_second_paint_in_one_frame_keeps_the_scene_unless_invalidated() {
        let mut page = Page::new(
            "<style>@keyframes slide { from {left:0} to {left:10px} }
             body { margin:0; height:64px; background:red }
             div { position:absolute; animation:slide 1s linear both }</style>
             <body id=b><div></div></body>",
        );
        assert_eq!(page.frame(), (true, RED));
        unsafe {
            // Early recording and final validation sample one animation tick.
            assert_eq!(dom_paint(page.0, 32.), 1);
            assert_eq!(dom_paint(page.0, 32.), 0);
            // A late change followed by an observer's geometry read must still paint.
            page.style("b", "background:blue");
            (*page.0).layout();
            assert_eq!(page.frame(), (true, BLUE));
            // Resizing and completed decoding must likewise invalidate the scene.
            dom_resize(page.0, SIDE, SIDE, 1., false);
            assert_eq!(dom_paint(page.0, 32.), 1);
            (&*page.0).decoder.arrived.store(true, Ordering::Release);
            assert_eq!(dom_paint(page.0, 32.), 1);
        }
    }

    #[test]
    fn a_page_keeps_its_picture_until_it_can_be_painted() {
        let mut page = Page::new("<body id=b style='margin:0;height:64px;background:red'>");
        assert_eq!(page.frame(), (true, RED));
        FAULT.set(true);
        page.style("b", "margin:0;height:64px;background:blue");
        assert_eq!(page.frame(), (false, RED));
        FAULT.set(false);
        // The same scene is not tried again.
        assert_eq!(page.frame(), (false, RED));
        // Another one is, but not at once.
        page.style("b", "margin:0;height:64px;background:lime");
        assert_eq!(page.frame(), (false, RED));
        std::thread::sleep(REST);
        assert_eq!(page.frame(), (true, LIME));
        page.style("b", "margin:0;height:64px;background:blue");
        assert_eq!(page.frame(), (true, BLUE));
    }

    /// `PageFiles` panics for this address, in the middle of the styles.
    #[test]
    fn a_page_goes_on_after_a_panic_in_the_layout() {
        let mut page = Page::new("<body id=b style='margin:0;height:64px;background:red'>");
        assert_eq!(page.frame(), (true, RED));
        page.style("b", "margin:0;height:64px;background:url(file:///panic-on-purpose)");
        assert_eq!(page.frame(), (false, RED));
        page.style("b", "margin:0;height:64px;background:blue");
        assert_eq!(page.frame(), (true, BLUE));
    }

    #[test]
    fn a_panic_in_a_call_gives_nothing() {
        let page = Page::new("<p id=p>");
        let call = |bad: bool| guard(page.0, || if bad { panic!("bad call") } else { 7_u32 });
        assert_eq!([call(true), call(true), call(false)], [0, 0, 7]);
        assert_eq!(unsafe { &(*page.0).net }.reported.len(), 1);
        assert!(!INSIDE.get());
    }
}
