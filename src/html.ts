import { NodeHtmlMarkdown } from "node-html-markdown";

/** Elements whose contents are never useful (or safe) to hand to a model. */
const IGNORED_ELEMENTS = ["script", "style", "noscript", "template", "head", "title", "meta", "link", "object", "embed"];

const converter = new NodeHtmlMarkdown({
  ignore: IGNORED_ELEMENTS,
  bulletMarker: "-",
  maxConsecutiveNewlines: 2,
  keepDataImages: false,
  useLinkReferenceDefinitions: false,
});

export const DEFAULT_MAX_MARKDOWN_CHARS = 60_000;

export interface MarkdownOptions {
  /** Relative links (e.g. /courses/1/files/2) are resolved against this origin. */
  baseUrl?: string;
  maxChars?: number;
}

function absolutizeLinks(html: string, baseUrl: string): string {
  return html.replace(/\b(href|src)\s*=\s*(["'])\/(?!\/)/gi, (_match, attr: string, quote: string) => {
    return `${attr}=${quote}${baseUrl}/`;
  });
}

/**
 * Converts Canvas rich-content HTML to clean markdown. Scripts, styles and embedded
 * objects are dropped. Returns an empty string for null/blank input.
 */
export function htmlToMarkdown(html: string | null | undefined, options: MarkdownOptions = {}): string {
  if (!html || html.trim() === "") return "";

  const source = options.baseUrl ? absolutizeLinks(html, options.baseUrl) : html;
  let markdown = converter
    .translate(source)
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const maxChars = options.maxChars ?? DEFAULT_MAX_MARKDOWN_CHARS;
  if (markdown.length > maxChars) {
    markdown =
      markdown.slice(0, maxChars) +
      `\n\n[Truncated: showing the first ${maxChars} of ${markdown.length} characters. Open the page in Canvas for the rest.]`;
  }
  return markdown;
}
