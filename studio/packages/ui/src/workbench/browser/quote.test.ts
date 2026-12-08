import { expect, it } from "vitest";
import { formatBrowserInspection } from "./quote.js";

it("puts site text inside fences so it cannot break out of the element quote", () => {
  const result = formatBrowserInspection({
    url: "https://example.test/component",
    selector: "#submit",
    html: "<button>~~~~</button>",
    styles: { color: "rgb(10, 20, 30)" },
    width: 120,
    height: 30,
  });
  expect(result).toContain("页面：https://example.test/component\n元素：#submit\n尺寸：120 × 30 px");
  expect(result).toContain("~~~~~html\n<button>~~~~</button>\n~~~~~");
  expect(result).toContain("~~~css\ncolor: rgb(10, 20, 30);\n~~~");
});
