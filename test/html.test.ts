import { describe, expect, it } from "vitest";
import { htmlToMarkdown } from "../src/html.js";

describe("htmlToMarkdown", () => {
  it("converts headings, emphasis, lists and links", () => {
    const markdown = htmlToMarkdown(
      '<h2>Essay 1</h2><p>Write <strong>1,000 words</strong> on <em>one</em> topic.</p>' +
        '<ul><li>Cite 3 sources</li><li>Submit as <a href="https://example.com/guide">PDF</a></li></ul>',
    );
    expect(markdown).toContain("## Essay 1");
    expect(markdown).toContain("**1,000 words**");
    expect(markdown).toContain("- Cite 3 sources");
    expect(markdown).toContain("[PDF](https://example.com/guide)");
  });

  it("strips scripts and styles, including their contents", () => {
    const markdown = htmlToMarkdown(
      '<style>.x{color:red}</style><script>alert("pwned")</script>' +
        '<link rel="stylesheet" href="https://cdn.example/theme.css"><p>Due Friday</p><script src="x.js"></script>',
    );
    expect(markdown).toBe("Due Friday");
  });

  it("keeps tables readable", () => {
    const markdown = htmlToMarkdown(
      "<table><tr><th>Week</th><th>Due</th></tr><tr><td>1</td><td>Quiz 1, Sept 5</td></tr></table>",
    );
    expect(markdown).toMatch(/Week\s*\|\s*Due/);
    expect(markdown).toContain("Quiz 1, Sept 5");
  });

  it("resolves relative Canvas links against the base URL", () => {
    const markdown = htmlToMarkdown('<a href="/courses/1/files/2/download">Rubric</a>', {
      baseUrl: "https://canvas.test",
    });
    expect(markdown).toBe("[Rubric](https://canvas.test/courses/1/files/2/download)");
  });

  it("returns an empty string for null or blank input", () => {
    expect(htmlToMarkdown(null)).toBe("");
    expect(htmlToMarkdown("   ")).toBe("");
  });

  it("truncates very long content with a notice", () => {
    const markdown = htmlToMarkdown(`<p>${"word ".repeat(500)}</p>`, { maxChars: 100 });
    expect(markdown.length).toBeLessThan(260);
    expect(markdown).toMatch(/Truncated: showing the first 100 of/);
  });
});
