"use client";

import { useState, useEffect, useRef } from "react";
import { notifyFormDraftChange } from "@/lib/formDraftChange";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TipTapLink from "@tiptap/extension-link";
import TipTapImage from "@tiptap/extension-image";
import { Markdown } from "tiptap-markdown";
import { useActionFormPending } from "@/components/ActionForm";
import { useFormUploadBusy } from "@/hooks/useFormUploadBusy";
import { useToast } from "@/components/Toast";
import { validateUploadFile, validateUploadSelection } from "@/lib/uploadRules";
import { shrinkLargeImageForRouteUpload } from "@/hooks/useR2Upload";
import { isFirstPartyMediaUrl } from "@/lib/urlValidation";

type Props = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  name?: string;
  required?: boolean;
  ariaLabel?: string;
};

function normalizeSafeLink(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\")) {
    return value;
  }

  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  try {
    const url = new URL(candidate);
    // Published posts only keep https and mailto links (blogMarkdown.ts), so
    // an http link would save but lose its destination. Upgrade it instead.
    if (url.protocol === "http:") url.protocol = "https:";
    if (url.protocol === "https:" || url.protocol === "mailto:") {
      return url.toString();
    }
  } catch (error) {
    console.warn("[markdown-toolbar] invalid link URL", error);
  }
  return null;
}

function markdownUploadImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || !isFirstPartyMediaUrl(value)) return null;
  return value;
}

export default function MarkdownToolbar({
  value,
  onChange,
  placeholder,
  name,
  ariaLabel = "Rich text editor",
}: Props) {
  const { toast } = useToast();
  const saving = useActionFormPending();
  const [uploading, setUploading] = useState(false);
  const imageButton = useFormUploadBusy<HTMLButtonElement>(uploading);
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const linkButton = useRef<HTMLButtonElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (showLinkInput) linkInput.current?.focus();
  }, [showLinkInput]);

  function cancelLink() {
    setShowLinkInput(false);
    setLinkUrl("");
    linkButton.current?.focus();
  }

  const editor = useEditor({
    extensions: [
      // StarterKit brings its own link, which opens a tab when clicked here.
      StarterKit.configure({ link: false }),
      TipTapLink.configure({ openOnClick: false, defaultProtocol: "https" }),
      TipTapImage,
      Markdown,
    ],
    content: value,
    onUpdate: ({ editor }) => {
      const storage = editor.storage as { markdown?: { getMarkdown: () => string } };
      const md = storage.markdown?.getMarkdown() ?? "";
      onChange(md);
      // Toolbar formatting fires no input event; tell the form it changed.
      notifyFormDraftChange(editor.view.dom);
    },
    editorProps: {
      attributes: {
        class:
          "prose prose-neutral max-w-none prose-headings:font-medium " +
          "prose-a:text-[#2C1F1A] prose-a:underline-offset-4 prose-img:rounded-xl " +
          "p-4 min-h-[300px] focus:outline-none",
        "data-placeholder": placeholder ?? "Write your post...",
        "aria-label": ariaLabel,
      },
    },
  });

  function applyLink() {
    if (!editor) return;
    const safeUrl = normalizeSafeLink(linkUrl);
    if (!safeUrl) {
      toast("Enter a valid web address, email (mailto:), or internal link.", "error");
      return;
    }
    // With the cursor inside an existing link (and nothing selected), widen
    // to the whole link so Apply changes it.
    editor.chain().focus().extendMarkRange("link").setLink({ href: safeUrl }).run();
    setShowLinkInput(false);
    setLinkUrl("");
  }

  // Force re-render on every editor transaction so isActive() reflects current state
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const handler = () => setTick((t) => t + 1);
    editor.on("transaction", handler);
    return () => { editor.off("transaction", handler); };
  }, [editor]);

  if (!editor) return null;

  const btnClass = (active: boolean) =>
    `px-2 py-1 text-sm rounded-md transition-colors ${
      active
        ? "bg-[#2C1F1A] text-white"
        : "text-neutral-700 hover:bg-neutral-200"
    }`;

  return (
    <div className="overflow-hidden rounded-md border border-neutral-200 bg-white field-shell">
      {/* Hidden input for formData submission — always contains markdown */}
      {name && <input type="hidden" name={name} value={value} />}

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-0.5 border-b border-neutral-200 bg-neutral-50 px-2 py-1.5">
        <button
          type="button"
          title="Bold"
          onClick={() => editor.chain().focus().toggleBold().run()}
          aria-pressed={editor.isActive("bold")}
          className={btnClass(editor.isActive("bold"))}
        >
          <span className="font-bold">B</span>
        </button>
        <button
          type="button"
          title="Italic"
          onClick={() => editor.chain().focus().toggleItalic().run()}
          aria-pressed={editor.isActive("italic")}
          className={btnClass(editor.isActive("italic"))}
        >
          <span className="italic">I</span>
        </button>
        <button
          type="button"
          title="Strikethrough"
          onClick={() => editor.chain().focus().toggleStrike().run()}
          aria-pressed={editor.isActive("strike")}
          className={btnClass(editor.isActive("strike"))}
        >
          <span className="line-through">S</span>
        </button>

        <div className="w-px h-5 bg-neutral-300 mx-1" />

        <button
          type="button"
          title="Heading 2"
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          aria-pressed={editor.isActive("heading", { level: 2 })}
          className={btnClass(editor.isActive("heading", { level: 2 }))}
        >
          H2
        </button>
        <button
          type="button"
          title="Heading 3"
          onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          aria-pressed={editor.isActive("heading", { level: 3 })}
          className={btnClass(editor.isActive("heading", { level: 3 }))}
        >
          H3
        </button>

        <div className="w-px h-5 bg-neutral-300 mx-1" />

        <button
          type="button"
          title="Bullet list"
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          aria-pressed={editor.isActive("bulletList")}
          className={btnClass(editor.isActive("bulletList"))}
        >
          &bull;
        </button>
        <button
          type="button"
          title="Numbered list"
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          aria-pressed={editor.isActive("orderedList")}
          className={btnClass(editor.isActive("orderedList"))}
        >
          1.
        </button>
        <button
          type="button"
          title="Blockquote"
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          aria-pressed={editor.isActive("blockquote")}
          className={btnClass(editor.isActive("blockquote"))}
        >
          &ldquo;
        </button>
        <button
          type="button"
          title="Code block"
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}
          aria-pressed={editor.isActive("codeBlock")}
          className={btnClass(editor.isActive("codeBlock"))}
        >
          {"</>"}
        </button>

        <div className="w-px h-5 bg-neutral-300 mx-1" />

        <button
          type="button"
          title="Link"
          ref={linkButton}
          onClick={() => {
            setShowLinkInput((open) => !open);
            setLinkUrl(editor.getAttributes("link").href ?? "");
          }}
          // Opens the URL form rather than toggling the mark, so state is in the name.
          aria-label={editor.isActive("link") ? "Edit link" : "Link"}
          aria-expanded={showLinkInput}
          className={btnClass(editor.isActive("link"))}
        >
          Link
        </button>
        {showLinkInput && (
          // Not a <form>: this sits inside the post's own form, and a nested
          // form's submit can reach the outer one instead of applying the link.
          <div
            className="flex items-center gap-1"
            role="group"
            aria-label="Link"
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault();
              event.stopPropagation();
              cancelLink();
            }}
          >
            <label className="sr-only" htmlFor="markdown-link-url">
              Link URL
            </label>
            <input
              id="markdown-link-url"
              ref={linkInput}
              value={linkUrl}
              onChange={(event) => setLinkUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                // Enter applies the link; it must not submit the post.
                event.preventDefault();
                if (linkUrl.trim()) applyLink();
              }}
              placeholder="https://example.com"
              className="h-8 w-44 rounded-md border border-neutral-300 bg-white px-2 text-sm"
            />
            <button
              type="button"
              onClick={applyLink}
              className="h-8 rounded-md bg-[#2C1F1A] px-2 text-xs text-white hover:bg-[#3A2A24] disabled:opacity-50"
              disabled={!linkUrl.trim()}
            >
              Apply
            </button>
            {editor.isActive("link") && (
              <button
                type="button"
                className="h-8 rounded-md border border-neutral-300 px-2 text-xs text-neutral-700 hover:bg-neutral-100"
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  setShowLinkInput(false);
                  setLinkUrl("");
                }}
              >
                Remove
              </button>
            )}
            <button
              type="button"
              className="h-8 rounded-md border border-neutral-300 px-2 text-xs text-neutral-700 hover:bg-neutral-100"
              onClick={cancelLink}
            >
              Cancel
            </button>
          </div>
        )}
        <button
          type="button"
          title="Image"
          ref={imageButton}
          disabled={saving || uploading}
          aria-busy={uploading || undefined}
          onClick={() => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = "image/*";
            input.onchange = async () => {
              const file = input.files?.[0];
              // The file picker can return after Save or after leaving the editor.
              if (!file || !imageButton.current || imageButton.current.disabled) return;
              setUploading(true);
              try {
                validateUploadSelection("blogImage", file, 0);
                const upload = await shrinkLargeImageForRouteUpload(file);
                if (!imageButton.current) return;
                validateUploadFile("blogImage", upload, 0);

                const form = new FormData();
                form.set("file", upload);
                form.set("endpoint", "blogImage");
                form.set("fileIndex", "0");
                const uploadRes = await fetch("/api/upload/image", {
                  method: "POST",
                  body: form,
                });
                if (!uploadRes.ok) {
                  const body = await uploadRes.json().catch(() => ({} as { error?: string }));
                  throw new Error(body.error ?? "Image upload failed.");
                }
                const body = await uploadRes.json().catch((): unknown => null);
                const publicUrl = markdownUploadImageUrl(
                  body && typeof body === "object" ? (body as { publicUrl?: unknown }).publicUrl : null,
                );
                if (!publicUrl) {
                  throw new Error("Image upload returned an invalid URL.");
                }
                if (!imageButton.current) return;
                editor.chain().focus().setImage({ src: publicUrl }).run();
              } catch (error) {
                if (!imageButton.current) return;
                toast(
                  error instanceof Error
                    ? error.message
                    : "Image upload failed. Check the file size and format, then try again.",
                  "error",
                );
              } finally {
                setUploading(false);
              }
            };
            input.click();
          }}
          className={btnClass(false)}
        >
          {uploading ? "Uploading…" : "Image"}
        </button>
        <button
          type="button"
          title="Horizontal rule"
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
          className={btnClass(false)}
        >
          &#x2015;
        </button>
      </div>

      {/* Editor content area */}
      <div className="bg-white">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
