import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";
import { loadWithStubs } from "./helpers/load-with-stubs.mjs";

const root = process.env.BLOG_MEDIA_SOURCE_ROOT ?? process.cwd();
const source = path => resolve(root, path);
const videos = loadWithStubs(source("src/lib/blogVideo.ts"));
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
// Compile the actual article video expression, not a duplicate iframe builder.
// Other article DB/markup paths and the provider network/player are not run.
const text = readFileSync(source("src/app/blog/[slug]/page.tsx"), "utf8");
const file = ts.createSourceFile("article.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let expression;
function visit(node) {
  if (ts.isJsxExpression(node) && node.expression && ts.isBinaryExpression(node.expression)
    && node.expression.left.getText(file) === "video" && node.expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) expression = node.expression;
  ts.forEachChild(node, visit);
}
visit(file); assert.ok(expression, "execute the actual article video JSX");
const output = ts.transpileModule(`exports.render = (video, post) => (${expression.getText(file)});`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const exports = {};
new Function("exports", "require", "blogVideoEmbedSource", output)(exports, () => jsx, videos.blogVideoEmbedSource);
function iframe(url, title = "Finishing an oak tabletop") {
  const embed = videos.extractBlogVideoEmbed(url);
  return nodes(exports.render(embed, { title })).find(node => node.type === "iframe");
}
const id = "dQw4w9WgXcQ";
for (const [url, query] of [
  [`https://www.youtube.com/watch?v=${id}&start=30&end=90`, "start=30&end=90"],
  [`https://youtu.be/${id}?t=1m30s`, "start=90"],
  [`https://www.youtube.com/shorts/${id}?t=1h2m3s`, "start=3723"],
  [`https://www.youtube-nocookie.com/embed/${id}?t=12&end=45`, "start=12&end=45"],
  [`https://www.youtube.com/watch?v=${id}&t=30&start=60&end=90`, "start=60&end=90"],
  [`https://youtu.be/${id}?start=bad&t=30s&end=60`, "start=30&end=60"],
  [`https://youtu.be/${id}?start=10&start=20&end=45`, "start=20&end=45"],
]) {
  test(`video playback: article iframe retains validated timing from ${url}`, () => {
    const frame = iframe(url); assert.equal(frame.props.src, `https://www.youtube-nocookie.com/embed/${id}?${query}`);
    assert.equal(frame.props.title, "Video: Finishing an oak tabletop");
    assert.equal(frame.props.allowFullScreen, true);
    assert.equal(new URL(frame.props.src).searchParams.has("autoplay"), false);
  });
}
test("video playback: storage normalization and final iframe agree about duplicate timing keys", () => {
  const raw = `https://youtu.be/${id}?t=5&t=2m&end=180&si=tracking`;
  const normalized = videos.normalizeBlogVideoUrlString(raw);
  assert.equal(iframe(raw).props.src, iframe(normalized).props.src);
  assert.equal(iframe(normalized).props.src, `https://www.youtube-nocookie.com/embed/${id}?start=120&end=180`);
});
test("video playback: zero explicitly overrides t and invalid/unsafe timings do not reach the player", () => {
  assert.equal(iframe(`https://youtu.be/${id}?start=0&t=30&end=60`).props.src, `https://www.youtube-nocookie.com/embed/${id}?end=60`);
  for (const timing of ["t=-3", "start=1e3", "t=1.5", "t=3m2h", "t=9007199254740992", "end=0", "t=alert(1)"]) {
    assert.equal(iframe(`https://youtu.be/${id}?${timing}`).props.src, `https://www.youtube-nocookie.com/embed/${id}`);
  }
  assert.equal(iframe(`https://youtu.be/${id}?start=90&end=60`).props.src, `https://www.youtube-nocookie.com/embed/${id}?start=90`);
});
test("video playback: plain YouTube and Vimeo sources keep their existing provider URLs", () => {
  assert.equal(iframe(`https://youtu.be/${id}`).props.src, `https://www.youtube-nocookie.com/embed/${id}`);
  assert.equal(iframe("https://vimeo.com/123456789").props.src, "https://player.vimeo.com/video/123456789");
});
test("video playback: both providers identify the article rather than announcing a generic Video", () => {
  for (const url of [`https://youtu.be/${id}`, "https://vimeo.com/123456789"]) {
    assert.equal(iframe(url, 'Oak & ash: a "small" build').props.title, 'Video: Oak & ash: a "small" build');
  }
});
test("video playback: existing URL refusals and non-timing parameter exclusions remain intact", () => {
  for (const url of ["javascript:alert(1)", `https://youtube.com.evil.example/watch?v=${id}`, `http://youtu.be/${id}`, "https://www.youtube.com/playlist?list=PL123"]) {
    assert.equal(iframe(url), undefined); assert.equal(videos.extractBlogVideoEmbed(url), null);
  }
  const frame = iframe(`https://youtu.be/${id}?t=30&autoplay=1&enablejsapi=1&origin=https://evil.example&si=tracking`);
  assert.equal(frame.props.src, `https://www.youtube-nocookie.com/embed/${id}?start=30`);
});
