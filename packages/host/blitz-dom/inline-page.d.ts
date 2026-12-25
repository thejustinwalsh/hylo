/** A page without styles still needs the rules that `transformNativeCss` adds, as for a dialog. */
export declare function withBaseStyles(html: string): string;
/**
 * Reads a built page, inlines its stylesheets and takes out its module scripts.
 * Blitz has no network provider here, and the runtime loads the scripts itself.
 */
export declare function inlinePage(path: string): {
    html: string;
    scripts: string[];
    title: string;
};
