// What the lens judges: plain HTML with a library equivalent, filler text, colours a page passes to a
// library component, and the categories the panel shows.

const EQUIVALENTS = {
  button: ['Button', 'IconButton'],
  input: ['Input', 'TextField', 'TextInput', 'Checkbox', 'Radio', 'Switch'],
  select: ['Select', 'Combobox', 'Dropdown'],
  table: ['Table', 'DataTable', 'DataGrid', 'Grid'],
  textarea: ['Textarea', 'TextArea'],
  dialog: ['Dialog', 'Modal'],
};
const PLACEHOLDER = /\b(?:lorem|ipsum|TODO|FIXME|TBD)\b|\b(?:John|Jane) Doe\b/i;
// "Item 1" is filler when it's the whole text; inside a sentence ("collect Item 1 to unlock") it's content.
export const NUMBERED = /^\s*(?:comment|item|row|test|title|label|option|card) \d+\s*$/i;
export const placeholderIn = (text, context = text) => (text.match(PLACEHOLDER) || (NUMBERED.test(context) && text.match(NUMBERED)))?.[0]?.trim() || null;

// Each category has a colour and an outline style, so they differ without colour too.
export const KINDS = {
  hand: { color: '#d92d20', ink: '#fff', line: 'solid', label: 'Plain HTML', help: 'Plain HTML where the library has a component' },
  custom: { color: '#f5b30b', ink: '#3b2600', line: 'double', label: 'Custom UI', help: 'UI drawn by hand (backgrounds, borders, shadows) instead of library components' },
  token: { color: '#7a5af8', ink: '#fff', line: 'dashed', label: 'Hard-coded colours', help: 'Colours that are not design tokens' },
  placeholder: { color: '#0e7090', ink: '#fff', line: 'dotted', label: 'Dummy text', help: 'Lorem ipsum, John Doe, TODO and similar' },
};
export const SEVERITY = ['hand', 'custom', 'token', 'placeholder'];
export const DS_COLOR = '#079455';

// An <input> is a different control per type: a checkbox wants Checkbox, not Input.
const INPUT_TYPES = { checkbox: ['Checkbox', 'Switch'], radio: ['RadioGroup', 'Radio'], range: ['Slider', 'Range'], file: ['FileInput', 'FileUpload', 'Dropzone'], date: ['DatePicker', 'DateInput', 'Input'], color: ['ColorPicker'], submit: ['Button'], button: ['Button'], reset: ['Button'] };
// A <button> (or role=button/link) only says "clickable": it may be an action, a cell, a card, a tab or a
// chart mark. Its fix names no component, only a candidate in the hint, so agents don't force Button everywhere.
export const guessHint = (name) => `${name} if it's an action; if it's something else (a cell, card, tab, chip or chart part), the library component for that job, or none (a gap to report)`;
export const CLICKABLE = /^(button|submit|reset)$/i;
export function libraryEquivalent(tag, components, type = '') {
  const lower = new Map([...components].map((n) => [n.toLowerCase(), n]));
  const names = (tag === 'input' && INPUT_TYPES[type?.toLowerCase()]) || (tag === 'select' && type === 'listbox' && ['Listbox', 'MultiSelect', 'Combobox']) || EQUIVALENTS[tag] || [];
  return names.map((n) => lower.get(n.toLowerCase())).find(Boolean) || null;
}

// Colour the page passes to a library component (an inline style, or a utility class naming a
// palette colour or a raw value): off-token colours there are the page's, not the library's.
// Semantic classes (bg-primary, text-muted) and var() values are the library's own vocabulary.
const COLOUR_STYLE = /^(color|background|backgroundColor|backgroundImage|border|borderColor|border(Top|Right|Bottom|Left)(Color)?|outline|outlineColor|fill|stroke|boxShadow)$/;
const COLOUR_CLASS = /(?:^|\s)(?:[\w-]+:)*!?(?:bg|text|border|fill|stroke|from|via|to|outline|ring|decoration|divide|accent|caret|shadow)-(?:\[(?:#|rgb|hsl)[^\]]*\]|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}|black|white)(?:\/\d+)?(?=\s|$)/;
// Which style keys and utility prefixes set each kind of colour, so a finding is the page's only when the
// page set that property (a page border colour doesn't make the library's own background the page's).
const PROP_STYLE = { Text: /^(color|fill|stroke)$/, Background: /^background(Color)?$/, Gradient: /^background(Image)?$/, Border: /^(border|outline|boxShadow)/ };
const PROP_CLASS = { Text: /^(?:text|fill|stroke|decoration|caret|accent)-/, Background: /^(?:bg|from|via|to)-/, Gradient: /^(?:bg|from|via|to)-/, Border: /^(?:border|outline|ring|divide|shadow)-/ };
// The palette or raw-colour utility classes in a class string, for matching a finding to the source line that added it.
export const colourClasses = (className) => String(className || '').split(/\s+/).filter((c) => c && COLOUR_CLASS.test(` ${c}`));
export function colourOverride(props, what) {
  if (!props) return null;
  const style = props.style && typeof props.style === 'object' ? Object.entries(props.style).filter(([k, v]) => COLOUR_STYLE.test(k) && !/^\s*(var\(|none$|transparent$|inherit$|initial$|unset$|currentcolor$)/i.test(String(v)) && String(v).trim() !== '' && (!what || PROP_STYLE[what]?.test(k))).map(([k]) => k) : [];
  if (style.length) return `style ${style.join(', ')}`;
  const classes = typeof props.className === 'string' ? props.className.split(/\s+/).filter((c) => COLOUR_CLASS.test(` ${c}`) && (!what || PROP_CLASS[what]?.test(c.replace(/^(?:[\w-]+:)*!?/, '')))) : [];
  return classes.length ? `class ${classes[0]}` : null;
}
