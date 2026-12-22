// The target structure: one metaobject type per concern, each referenced from
// its own collection metafield, plus plain collection booleans.
// `from` is the legacy custom.* collection metafield a field is copied from.

export const GROUPS = [
  {
    type: 'creator_identity',
    name: 'Creator Identity',
    displayNameKey: 'name',
    fields: [
      { key: 'name', name: 'Name', type: 'single_line_text_field', from: null }, // filled with the collection title
      { key: 'logo', name: 'Logo', type: 'file_reference', image: true, from: 'creator_landing_page_logo' },
    ],
  },
  {
    type: 'creator_typography',
    name: 'Creator Typography',
    fields: [
      { key: 'heading_font_import', name: 'Heading Font Import', type: 'single_line_text_field', from: 'creator_landing_page_heading_font_import' },
      { key: 'body_font_import', name: 'Body Font Import', type: 'single_line_text_field', from: 'creator_landing_page_content_font_import' },
    ],
  },
  {
    type: 'creator_header_bar',
    name: 'Creator Header Bar',
    fields: [
      { key: 'header_background', name: 'Header Background', type: 'color', from: 'creator_landing_page_header_background' },
      { key: 'header_text_color', name: 'Header Text Color', type: 'color', from: 'creator_landing_page_header_content_color' },
      { key: 'header_outer_background', name: 'Header Outer Background', type: 'color', from: 'creator_landing_page_outer_header_background' },
      { key: 'header_border_thickness', name: 'Header Border Thickness', type: 'number_integer', from: 'creator_landing_page_header_border_thickness' },
    ],
  },
  {
    type: 'creator_accent_buttons',
    name: 'Creator Accent & Buttons',
    fields: [
      { key: 'accent_color', name: 'Accent Color', type: 'color', from: 'creator_landing_page_accent_color' },
      { key: 'button_primary_color', name: 'Button Primary Color', type: 'color', from: 'creator_landing_page_button_primary_background' },
      { key: 'button_secondary_color', name: 'Button Secondary Color', type: 'color', from: 'creator_landing_page_button_secondary_background' },
    ],
  },
  {
    type: 'creator_product_grid',
    name: 'Creator Product Grid',
    fields: [
      { key: 'page_background_image', name: 'Page Background Image', type: 'file_reference', image: true, from: 'product_grid_background_override' },
    ],
  },
  {
    type: 'creator_product_cards',
    name: 'Creator Product Cards',
    fields: [
      { key: 'card_background', name: 'Card Background', type: 'color', from: 'creator_landing_page_product_item_information_background' },
      { key: 'card_text_color', name: 'Card Text Color', type: 'color', from: 'creator_landing_page_product_item_link_color' },
      { key: 'card_background_image', name: 'Card Background Image', type: 'file_reference', image: true, from: 'creator_landing_page_product_item_background_image' },
      { key: 'card_rounded', name: 'Rounded Cards', type: 'boolean', from: 'creator_landing_page_product_item_toggle' },
    ],
  },
  {
    type: 'creator_collection_banner',
    name: 'Creator Collection Banner',
    fields: [
      { key: 'banner_background', name: 'Banner Background', type: 'color', from: 'collection_banner_background_color' },
      { key: 'banner_text_color', name: 'Banner Text Color', type: 'color', from: 'collection_banner_text_color' },
      { key: 'banner_text_alignment', name: 'Banner Text Alignment', type: 'single_line_text_field', choices: ['left', 'center', 'right'], from: 'collection_banner_text_alignment' },
      { key: 'banner_image', name: 'Banner Image', type: 'file_reference', image: true, from: 'collection_banner_image' },
    ],
  },
  {
    type: 'creator_socials',
    name: 'Creator Socials',
    fields: [
      { key: 'x_account', name: 'X', type: 'link', from: 'creator_landing_page_x_account' },
      { key: 'instagram_account', name: 'Instagram', type: 'link', from: 'creator_landing_page_instagram_account' },
      { key: 'youtube_account', name: 'YouTube', type: 'link', from: 'creator_landing_page_youtube_account' },
      { key: 'twitch_account', name: 'Twitch', type: 'link', from: 'creator_landing_page_twitch_account' },
      { key: 'tiktok_account', name: 'TikTok', type: 'link', from: 'creator_landing_page_tiktok_account' },
      { key: 'bluesky_account', name: 'Bluesky', type: 'link', from: 'creator_landing_page_bluesky_account' },
    ],
  },
];

// Namespace of every collection metafield this migration defines. Legacy values
// are read from the `custom` namespace (LEGACY_NAMESPACE).
export const NAMESPACE = 'creators';
export const LEGACY_NAMESPACE = 'custom';

// Collection metafield key for each group's reference: same as the metaobject type.
export const referenceKey = (group) => group.type;

// Plain collection metafields this migration defines, in NAMESPACE (custom.show_twitch_banner
// and the countdown date already exist and are left alone).
export const FLAGS = [
  {
    key: 'creator_overrides_enabled',
    name: 'Enable Creator Overrides',
    description: 'On: the theme reads this creator from the Creator metaobjects. Off: from the legacy creator_landing_page_* metafields.',
  },
  {
    key: 'shared_collection',
    name: 'Shared Collection',
    description: "On for collections that group several creators, such as Artist Alley. On a product page, a creator's own collection wins over a shared one.",
  },
];

// The four legacy theme settings that list creator collections.
export const LEGACY_LIST_SETTINGS = [
  'creator_landing_pages_collections',
  'creator_landing_pages_collections_overflow',
  'creator_landing_pages_collections_overflow_2',
  'creator_landing_pages_collections_overflow_3',
];
