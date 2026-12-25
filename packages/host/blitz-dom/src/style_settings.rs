//! What the style engine can do but leaves off. Blitz switches on what it lays out itself.
//! ../blitz-api.mjs says why the others stay off.
pub fn switch_on() {
    style_config::set_pref!("layout.css.has-selector.enabled", true);
    style_config::set_pref!("layout.css.nth-child-of.enabled", true);
    style_config::set_pref!("layout.css.at-scope.enabled", true);
    style_config::set_pref!("layout.css.alpha-color-function.enabled", true);
    style_config::set_pref!("layout.css.color-mix-multi-color.enabled", true);
    style_config::set_pref!("layout.css.container-queries.enabled", true);
    style_config::set_pref!("layout.css.display-animations.enabled", true);
    style_config::set_pref!("layout.css.fit-content-function.enabled", true);
    style_config::set_pref!("layout.css.font-synthesis.enabled", true);
    style_config::set_pref!("layout.css.font-variant-caps.all-values.enabled", true);
    style_config::set_pref!("layout.css.hyphens.enabled", true);
    style_config::set_pref!("layout.css.inherit-function.enabled", true);
    style_config::set_pref!("layout.css.light-dark.images.enabled", true);
    style_config::set_pref!("layout.css.properties-and-values.enabled", true);
    style_config::set_pref!("layout.css.quotes.match-parent.enabled", true);
    style_config::set_pref!("layout.css.revert-rule.enabled", true);
    style_config::set_pref!("layout.css.starting-style-at-rules.enabled", true);
    style_config::set_pref!("layout.css.stretch-size-keyword.enabled", true);
    style_config::set_pref!("layout.css.style-queries.enabled", true);
    style_config::set_pref!("layout.css.supports.at-rule.enabled", true);
    style_config::set_pref!("layout.css.svg-properties.enabled", true);
    style_config::set_pref!("layout.css.system-ui.enabled", true);
    style_config::set_pref!("layout.css.text-wrap-style.balance.enabled", true);
    style_config::set_pref!("layout.css.text-wrap-style.pretty.enabled", true);
    style_config::set_pref!("layout.css.webkit-fill-available.enabled", true);
    style_config::set_pref!("layout.css.white-space-collapse.preserve-spaces.enabled", true);
}
