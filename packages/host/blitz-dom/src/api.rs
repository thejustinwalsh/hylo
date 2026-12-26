//! How a function becomes part of the C ABI.

// Every function below requires a live pointer from `dom_new` and readable
// string arguments. Unknown handles are ignored.
macro_rules! api {
    ($($(#[$meta:meta])* fn $name:ident($dom:ident $(, $arg:ident: $ty:ty)*) $(-> $ret:ty)? $body:block)*) => {$(
        $(#[$meta])*
        ///
        /// # Safety
        /// See the note above the `api` macro.
        #[unsafe(no_mangle)]
        pub unsafe extern "C" fn $name(dom: *mut Dom $(, $arg: $ty)*) $(-> $ret)? {
            $crate::net::guard(dom, move || $(-> $ret)? {
                #[allow(unused_variables)]
                let $dom = unsafe { &mut *dom };
                $body
            })
        }
    )*};
}
