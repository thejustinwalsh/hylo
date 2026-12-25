// What Blitz offers that the host leaves alone, with the reason. `run.sh --check-api`
// fails on anything that is neither connected nor here, so an update of Blitz shows what is new.

/** Cargo features. */
export const features = {
  "parallel-construct": "It needs threads that the packaged app does not start.",
  devtools: "An app has no inspector.",
  tracing: "It writes a log for people who work on Blitz.",
  "log-phase-times": "It writes a log for people who work on Blitz.",
  autofocus: "input.ts does it, so that a dialog can choose its own field.",
  "font-embolden": "It thickens letters that Chrome leaves alone.",
  "apple-font-embolden": "It thickens letters that Chrome leaves alone.",
};

const notDrawn = "Blitz does not lay it out or draw it. css-gaps.ts warns.";
const notWeb = "Chrome does not have it.";
const tuning = "It changes how the engine works, and not what it can do.";
/** Settings of the style engine that stay off. */
export const settings = [
  [/anchor-positioning|border-area|border-shape|cross-fade|display-(math|ruby)|field-sizing|filter-urls|first-line|font-palette|font-variant-emoji|subgrid|initial-letter|margin-trim|text-(autospace|box|combine|emphasis)|ruby|scroll-(anchoring|driven|state)/, notDrawn],
  [/moz|osx-font-smoothing|custom-media|link-parameters|ident-function|random|fake-webkit-scrollbar|baseline-metric|control-characters|always_underline|modern-range-pseudos|motion-path-url|transitions-override|decoration-inset|ellipse-corners|marker\.restricted|appearance-base|font-tech|margin-rules/, notWeb],
  [/work-queue|stylo-threads|work-unit|layout\.threads|outline-offset\.snapping/, tuning],
  [/inverted-colors|reduced-transparency/, "media-queries.ts and our media features answer it."],
  [/display-webkit-box|webkit-fill-available\.all|webkit-input-placeholder/, "names.mjs translates it."],
  [/details-content/, "native-css.mjs styles the parts of <details>."],
];

/** Events of the window that the host does not send. */
export const inputs = {
  PointerLeave: "The host moves the pointer out of the page, which sends the same events.",
};

/** What Blitz asks of its window. */
export const shell = {
  set_cursor: "page.ts reads `dom_cursor`, which knows cursors from images.",
  set_ime_enabled: "The window reads which field has the focus.",
  set_ime_cursor_area: "The window reads the place of the caret in each frame.",
  request_window_close: "It is for a title bar that Blitz draws.",
  set_window_minimized: "It is for a title bar that Blitz draws.",
  set_window_maximized: "It is for a title bar that Blitz draws.",
  is_window_maximized: "It is for a title bar that Blitz draws.",
  set_window_decorations: "It is for a title bar that Blitz draws.",
  drag_window: "It is for a title bar that Blitz draws.",
  open_file_dialog: "`chooseFiles` in dom.ts asks the window, so that the page never waits.",
  open_devtools: "An app has no inspector.",
};

const own = "The host has its own, which a page's scripts can watch and stop.";
const inside = "Blitz calls it itself.";
const other = "The host reaches the same thing by another method.";
/** Public methods of the document that the host does not call: reason, then names. */
export const methods = [
  ["No adapter gives the tree to a screen reader yet.", "build_accessibility_tree"],
  ["They are for people who work on Blitz.", "print_subtree print_tree devtools devtools_mut set_devtools_provider set_devtools_title devtools_title"],
  [own, "submit_form construct_form_entry_list resolve_scroll_animation scroll_into_view scroll_to_fragment scroll_to_fragment_smooth get_fragment_target observe_resize unobserve_resize toggle_checkbox toggle_radio toggle_details_open get_selected_text zoom_by zoom_to"],
  ["Only iframes need them, and css-gaps.ts warns of an iframe.", "poll_subdocuments set_sub_document remove_sub_document sub_document_node_ids subdoc subdoc_mut"],
  ["An app does not print.", "media_type set_media_type"],
  ["The host gives everything when it opens the page.", "set_base_url set_html_parser_provider set_navigation_provider set_net_provider set_shell_provider base_url add_user_agent_stylesheet remove_user_agent_stylesheet useragent_stylesheets stylist_device set_stylist_device viewport viewport_mut get_viewport viewport_scroll set_viewport_scroll"],
  ["Files are beside the app, so they load at once.", "has_pending_critical_resources load_resource reload_resource_by_href handle_message handle_messages favicon_url"],
  ["The host draws each frame, so nothing has to wake it.", "needs_wakeup_at has_active_animations has_changes clear_changes frame_time set_frame_time time_origin rebase_clock incremental_layout set_incremental_layout scrollbar_opacity"],
  [other, "stylesheet_owner_nodes stylesheet_generation css_declaration_is_valid style_attr_get_property style_attr_set_property label_bound_input_element element_from_point node_client_rects inline_fragment_rects offset_rect pointer_capture_target has_text_selection has_focus set_style_property remove_style_property find_element_by_tag_name find_body_node find_head_node find_title_node root_element author_stylesheets make_stylesheet upsert_stylesheet_for_node add_stylesheet_for_node custom_widget_node_ids remove_custom_widget resolve_at_time_origin resolve_at_frame_time scroll_node_by scroll_node_by_has_changed scroll_viewport_by scroll_viewport_by_has_changed scroll_by closest closest_raw matches_selector_raw query_selector query_selector_raw query_selector_in_raw query_selector_all query_selector_all_raw query_selector_all_in_raw try_parse_selector_list previous_sibling_id next_sibling_id parent_id last_child_id element_name node_at_path template_contents try_template_contents append_text_to_node add_attrs_if_missing remove_and_drop_node_with remove_and_drop_all_children remove_node_if_unparented remove_node_if_unparented_with insert_nodes_after reparent_children replace_node_with prepend_nodes replace_children before_node after_node replace_with_nodes"],
  ["Our widgets keep no pictures in the renderer.", "take_pending_resource_deallocations"],
  [inside, "tree stylist queue_event pop_pending_event as_any_mut root_node_mut create_node process_style_element snapshot_node snapshot_node_state_only style_depends_on_state nearest_non_anonymous_ancestor focus_next_node focus_prev_node set_mousedown_node_id get_mousedown_node_id focus_nearest_focussable_ancestor active_node unactive_node hovered_scrollbar scrollbar_drag_target set_hover_to set_pointer_hover_to clear_hover refresh_hover update_selection_focus extend_text_selection_to_point union reset_form_owner resolve_node_id set_node set_anonymous is_active set_focus flush handle_pointer_move handle_pointer_leave resolve_layout_children resolve_deferred_tasks resolve_layout"],
];
