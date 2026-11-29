// Scripts injected into the ChatGPT webview. They run in the chatgpt.com page,
// so they are plain JavaScript strings and must not reference app code.
// Updated for ChatGPT's 2026 UI: reads generated blob:/https: images directly
// from RAM without clicking thumbnails (so the "Describe edits" lightbox never
// opens), tracks both legacy [data-message-author-role] and new
// [data-conversation-role]/[data-response-body] turns, and scopes results to
// assistant replies following the latest user turn.

export const CHATGPT_URL = "https://chatgpt.com/";

/** Installs the capture state, fetch/XHR hooks and a MutationObserver once per page. */
export const CAPTURE_SCRIPT = String.raw`
(() => {
  const cap = (window.__PIX_CAPTURE__ = window.__PIX_CAPTURE__ || {
    inputIds: new Set(),
    inputNames: new Set(),
    seenIds: new Set(),
    seenUrls: new Set(),
    candidates: [],
    minUserCount: 0,
  });
  if (cap.installed) return true;
  cap.installed = true;

  const fileId = (str) => {
    if (!str || typeof str !== "string") return null;
    if (str.startsWith("blob:")) return "blob_" + str.split("?")[0].split("#")[0].slice(-48).replace(/[^\w-]/g, "_").toLowerCase();
    const m = str.match(/[?&]id=((?:file|sed|user)[-_][a-zA-Z0-9_-]+)/i) || str.match(/((?:file|sed|user)[-_][a-zA-Z0-9_-]+)/i);
    if (m) return m[1].toLowerCase();
    try {
      const u = new URL(str, location.origin);
      const clean = (u.origin + u.pathname).replace(/[^\w-]/g, "_");
      if (clean.length > 10) return clean.slice(-60).toLowerCase();
    } catch (e) {}
    return null;
  };
  const normUrl = (str) => {
    const s = String(str || "").trim();
    if (!s) return "";
    if (s.startsWith("blob:")) return s.split("?")[0].split("#")[0];
    try { const u = new URL(s, location.origin); return (u.origin + u.pathname).toLowerCase(); }
    catch (e) { return s.split("?")[0].split("#")[0].toLowerCase(); }
  };
  cap.fileId = fileId;
  cap.normUrl = normUrl;

  const turnRole = (el) => {
    if (!el) return "";
    const direct = el.getAttribute && el.getAttribute("data-message-author-role");
    if (direct) return direct;
    if (el.hasAttribute && el.hasAttribute("data-response-body")) return "assistant";
    const conv = el.querySelector && el.querySelector("[data-conversation-role]");
    if (conv) return conv.getAttribute("data-conversation-role") || "";
    const auth = el.querySelector && el.querySelector("[data-message-author-role]");
    if (auth) return auth.getAttribute("data-message-author-role") || "";
    return "";
  };
  cap.turnRole = turnRole;

  const getUserElements = () => {
    const legacy = Array.from(document.querySelectorAll('[data-message-author-role="user"]'));
    if (legacy.length) return legacy;
    return Array.from(document.querySelectorAll('[data-conversation-role="user"]')).map((h) => h.closest('article, [data-testid^="conversation-turn-"]') || h.parentElement || h);
  };
  cap.getUserElements = getUserElements;

  const inUserTurn = (el) => {
    if (!el || !el.closest) return false;
    if (el.closest('form, #prompt-textarea, [class*="composer-attachment"], [data-testid*="attachment"], [data-message-author-role="user"], [data-conversation-role="user"], [data-testid*="user-message"]')) return true;
    const turn = el.closest('article, [data-testid^="conversation-turn-"], [data-testid*="conversation-turn"]');
    if (!turn) return false;
    if (turn.querySelector('[data-message-author-role="user"], [data-conversation-role="user"]')) {
      // Only treat as user if the image is not inside an assistant response body within the same container
      if (!el.closest('[data-message-author-role="assistant"], [data-response-body], [data-conversation-role="assistant"]')) return true;
    }
    return turnRole(turn) === "user";
  };
  cap.inUserTurn = inUserTurn;

  const isAfterBaselineUser = (el) => {
    if (!el || !cap.minUserCount) return true;
    const users = getUserElements();
    if (users.length < cap.minUserCount) return false;
    const anchor = users[users.length - 1];
    if (!anchor || !anchor.compareDocumentPosition) return true;
    return Boolean(anchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  };
  cap.isAfterBaselineUser = isAfterBaselineUser;

  cap.emit = (item, source) => {
    const url = String((item && item.url) || "").trim();
    if (!url || url.startsWith("data:image/svg")) return;
    const status = String(item.status || "").toLowerCase();
    if (status && status !== "success" && status !== "completed") return;
    if (item.fileSize && item.fileSize < 1024) return;
    const name = String(item.fileName || "").toLowerCase();
    if (name && (name.startsWith("pix-input-") || cap.inputNames.has(name))) return;
    const n = normUrl(url);
    if (n && cap.seenUrls.has(n)) return;
    const id = item.fileId || fileId(url) || "img_" + url.slice(-32).replace(/[^\w-]/g, "_");
    if (cap.inputIds.has(id) || cap.seenIds.has(id)) return;
    cap.seenIds.add(id);
    if (n) cap.seenUrls.add(n);
    cap.candidates.push({ fileId: id, url, fileName: item.fileName || "", source });
  };

  const isUpload = (method, url) => method === "POST" && /\/files|\/upload/.test(url);
  const watched = (url) => /\/backend-api\/|estuary|\/files|oaiusercontent/.test(url);
  const handleJson = (method, url, data) => {
    if (!data) return;
    if (isUpload(method, url)) {
      const id = data.id || (data.download_url ? fileId(data.download_url) : null);
      if (id) cap.inputIds.add(String(id).toLowerCase());
      if (data.file_name) cap.inputNames.add(String(data.file_name).toLowerCase());
      return;
    }
    const list = Array.isArray(data) ? data : [data];
    for (const d of list) {
      if (d && d.download_url) {
        cap.emit({ url: d.download_url, fileId: fileId(d.download_url), fileName: d.file_name, fileSize: d.file_size_bytes, status: d.status }, "network");
      }
    }
  };

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
      const method = String((args[0] && args[0].method) || (args[1] && args[1].method) || "GET").toUpperCase();
      if (watched(url)) res.clone().json().then((d) => handleJson(method, url, d)).catch(() => {});
    } catch (e) {}
    return res;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__pixUrl = typeof url === "string" ? url : "";
    this.__pixMethod = String(method || "GET").toUpperCase();
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener("load", function () {
      try {
        if (watched(this.__pixUrl) && this.responseText && this.responseText.includes("download_url")) {
          handleJson(this.__pixMethod, this.__pixUrl, JSON.parse(this.responseText));
        }
      } catch (e) {}
    });
    return origSend.apply(this, args);
  };

  const inspect = (img) => {
    if (!img || img.closest('nav, [class*="sidebar"], [class*="conversation-list"], [role="dialog"]')) return;
    const src = img.currentSrc || img.src || img.getAttribute("data-src") || "";
    if (!src || src.startsWith("data:image/svg") || /avatar|auth0|profile|favicon/.test(src)) return;
    if (inUserTurn(img)) {
      const id = fileId(src);
      if (id) cap.inputIds.add(id);
      cap.seenUrls.add(normUrl(src));
      return;
    }
    if (!isAfterBaselineUser(img)) return;
    if (img.closest('[aria-busy="true"], [class*="loading"], [class*="shimmer"], [class*="skeleton"], [class*="generating"]')) return;
    // Note: blob: URLs in background tabs may report naturalWidth=0 until decoded via fetch/createImageBitmap
    if (!src.startsWith("blob:")) {
      if (!img.complete) { img.addEventListener("load", () => inspect(img), { once: true }); return; }
      if ((img.naturalWidth || 0) < 64 || (img.naturalHeight || 0) < 64) return;
    }
    cap.emit({ url: src, fileId: fileId(src), fileName: img.getAttribute("alt") || "" }, "dom");
  };
  cap.inspect = inspect;

  new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.tagName === "IMG") inspect(node);
        else if (node.querySelectorAll) node.querySelectorAll("img").forEach(inspect);
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  return true;
})()
`;

/** True when the chat box is visible and no login button / auth page is shown. */
export const LOGIN_CHECK_SCRIPT = String.raw`
(() => {
  const input = document.querySelector('#prompt-textarea, .ProseMirror[contenteditable="true"], [contenteditable="true"], textarea');
  const loginButton = Array.from(document.querySelectorAll("button, a, [role='button']")).some((el) => {
    const r = el.getBoundingClientRect();
    const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    return r.width > 0 && r.height > 0 && /^(log in|sign up|đăng nhập|đăng ký)$/i.test(text);
  });
  const authRoute = /\/(auth|login|signup)(\/|$)/i.test(location.href);
  return Boolean(input && !authRoute && !loginButton);
})()
`;

/** Dismisses any open ChatGPT image lightbox ("Describe edits") so it never hijacks the chat composer. */
export const DISMISS_MODAL_SCRIPT = String.raw`
(() => {
  let closed = false;
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [data-state="open"]'));
  for (const dlg of dialogs) {
    const hasEditBox = dlg.querySelector('textarea[placeholder*="Describe edits" i], textarea[placeholder*="Mô tả chỉnh sửa" i], [placeholder*="Describe edits" i]');
    const closeBtn = dlg.querySelector('button[aria-label="Close"], button[aria-label*="Close" i], button[aria-label*="Đóng" i]');
    if (closeBtn && (hasEditBox || dlg.querySelector('img'))) {
      try { closeBtn.click(); closed = true; } catch (e) {}
    }
  }
  if (!closed && document.querySelector('textarea[placeholder*="Describe edits" i], [placeholder*="Describe edits" i]')) {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
    closed = true;
  }
  return closed;
})()
`;

/** Marks every image already in the conversation as seen, and records the user turn count before sending. */
export const RESET_CAPTURE_SCRIPT = (newChat: boolean, inputNames: string[], markExisting = true) => String.raw`
(() => {
  const cap = window.__PIX_CAPTURE__;
  if (!cap) return false;
  cap.candidates = [];
  if (${newChat}) {
    cap.seenIds.clear();
    cap.seenUrls.clear();
    cap.minUserCount = 1;
  } else {
    const existingUsers = cap.getUserElements ? cap.getUserElements().length : 0;
    cap.minUserCount = ${markExisting} ? existingUsers + 1 : Math.max(0, existingUsers);
  }
  ${JSON.stringify(inputNames)}.forEach((n) => cap.inputNames.add(String(n).toLowerCase()));
  if (!${markExisting}) return true;
  document.querySelectorAll("img").forEach((img) => {
    const src = img.currentSrc || img.src || "";
    if (!src) return;
    const id = cap.fileId(src);
    if (id) cap.seenIds.add(id);
    cap.seenUrls.add(cap.normUrl(src));
  });
  document.querySelectorAll('a[href*="/files/"], a[download]').forEach((a) => {
    const id = cap.fileId(a.getAttribute("href") || "");
    if (id) cap.seenIds.add(id);
  });
  return true;
})()
`;

/**
 * Counts attached files in ChatGPT's 2026 composer (chips in .composer-attachment-surface,
 * form blob:/data: thumbnails, or [data-testid*="attachment"]) and reports whether uploads are still in progress.
 */
export const ATTACHMENT_STATUS_SCRIPT = String.raw`
(() => {
  const input = document.querySelector('#prompt-textarea, .ProseMirror[contenteditable="true"]');
  const scope = (input && (input.closest("form") || input.closest('[class*="composer"]') || input.parentElement?.parentElement)) || document.querySelector("form");
  if (!scope) return { count: -1, uploading: false };
  const seen = new Set();
  let count = 0;
  scope.querySelectorAll('[class*="composer-attachment"], [data-testid*="attachment"], img[src^="blob:"], img[src^="data:image/"], img[src*="oaiusercontent"], img[src*="files"]').forEach((el) => {
    const root = el.closest('[class*="composer-attachment"], [data-testid*="attachment"]') || el;
    if (seen.has(root)) return;
    seen.add(root);
    count += 1;
  });
  const uploading = Boolean(
    scope.querySelector('[role="progressbar"], [class*="progressbar"], [class*="uploading"], [aria-label*="Uploading" i], [aria-label*="Đang tải" i]')
  );
  return { count, uploading };
})()
`;

/** Backwards-compatible count helper. */
export const ATTACHMENT_COUNT_SCRIPT = String.raw`
(() => {
  const input = document.querySelector('#prompt-textarea, .ProseMirror[contenteditable="true"]');
  const scope = (input && (input.closest("form") || input.closest('[class*="composer"]') || input.parentElement?.parentElement)) || document.querySelector("form");
  if (!scope) return -1;
  const seen = new Set();
  let count = 0;
  scope.querySelectorAll('[class*="composer-attachment"], [data-testid*="attachment"], img[src^="blob:"], img[src^="data:image/"], img[src*="oaiusercontent"], img[src*="files"]').forEach((el) => {
    const root = el.closest('[class*="composer-attachment"], [data-testid*="attachment"]') || el;
    if (seen.has(root)) return;
    seen.add(root);
    count += 1;
  });
  return count;
})()
`;

/** Blacklists everything currently attached or posted by the user. */
export const REGISTER_UPLOADS_SCRIPT = String.raw`
(() => {
  const cap = window.__PIX_CAPTURE__;
  if (!cap) return false;
  document.querySelectorAll('form img, [class*="composer-attachment"] img, [data-testid*="attachment"] img, [data-message-author-role="user"] img, a[href*="backend-api/files"]').forEach((el) => {
    const src = el.currentSrc || el.src || el.getAttribute("href") || "";
    const id = cap.fileId(src);
    if (id) cap.inputIds.add(id);
    if (src) cap.seenUrls.add(cap.normUrl(src));
  });
  if (cap.getUserElements) {
    cap.getUserElements().forEach((turn) => {
      turn.querySelectorAll("img").forEach((img) => {
        const src = img.currentSrc || img.src || "";
        const id = cap.fileId(src);
        if (id) cap.inputIds.add(id);
        if (src) cap.seenUrls.add(cap.normUrl(src));
      });
    });
  }
  cap.candidates = cap.candidates.filter((c) => !cap.inputIds.has(c.fileId) && !cap.seenUrls.has(cap.normUrl(c.url)));
  return true;
})()
`;

export type ReferenceFile = { name: string; dataUrl: string };

/**
 * Fills the main ChatGPT chat composer (strictly avoiding the image lightbox's
 * "Describe edits" box), attaches any fallback reference images, waits for
 * upload spinners to finish, and clicks Send.
 */
export const FILL_AND_SEND_SCRIPT = (prompt: string, files: ReferenceFile[], _nativeEdit = false) => String.raw`
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const promptText = ${JSON.stringify(prompt)};
  const refs = ${JSON.stringify(files)};
  const visible = (el) => {
    if (!el) return false;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return s.display !== "none" && s.visibility !== "hidden" && (r.width > 0 || r.height > 0 || el.getClientRects().length > 0);
  };

  // Close any open image editor modal ("Describe edits") so we always talk to the main thread composer
  const closeDialog = document.querySelector('[role="dialog"] button[aria-label*="Close" i], [role="dialog"] button[aria-label*="Đóng" i]');
  if (closeDialog) { try { closeDialog.click(); await sleep(350); } catch (e) {} }

  const isEditModalInput = (el) => {
    const ph = (el.getAttribute("placeholder") || el.getAttribute("aria-label") || "").toLowerCase();
    if (/describe edits|mô tả chỉnh sửa/.test(ph)) return true;
    return Boolean(el.closest('[role="dialog"]'));
  };

  const findInput = () => {
    const direct = document.querySelector("#prompt-textarea");
    if (direct && !isEditModalInput(direct)) return direct;
    const all = Array.from(document.querySelectorAll(
      '#prompt-textarea, .ProseMirror[contenteditable="true"], form [contenteditable="true"], form textarea, [role="textbox"]'
    )).filter((el) => visible(el) && !isEditModalInput(el));
    return all.find((el) => el.id === "prompt-textarea") || all[0] || null;
  };
  const click = (el) => {
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
    el.click();
  };
  const getText = (el) => String((el && (el.innerText || el.textContent || el.value)) || "").trim();
  const setText = (el, value) => {
    el.focus();
    if (el.isContentEditable || el.getAttribute("contenteditable") === "true") {
      try {
        const sel = getSelection();
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
        document.execCommand("delete", false);
        const inserted = document.execCommand("insertText", false, value);
        if (!inserted || !getText(el)) {
          el.innerHTML = "";
          const p = document.createElement("p");
          p.textContent = value;
          el.appendChild(p);
        }
      } catch (e) {
        el.textContent = value;
      }
    } else {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) desc.set.call(el, value);
      else el.value = value;
    }
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  let input = findInput();
  for (let i = 0; !input && i < 35; i++) { await sleep(300); input = findInput(); }
  if (!input) return { ok: false, reason: "input_not_found" };

  if (refs.length) {
    const buildFiles = () => refs.map((ref) => {
      const [head, body] = ref.dataUrl.split(",");
      const mime = (head.match(/^data:([^;]+);/) || [])[1] || "image/png";
      const bin = atob(body || "");
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new File([bytes], ref.name, { type: mime });
    });
    const transfer = () => { const dt = new DataTransfer(); buildFiles().forEach((f) => dt.items.add(f)); return dt; };
    const countChips = () => {
      const scope = input.closest("form") || input.closest('[class*="composer"]') || document.querySelector("form");
      if (!scope) return 0;
      const seen = new Set();
      let n = 0;
      scope.querySelectorAll('[class*="composer-attachment"], [data-testid*="attachment"], img[src^="blob:"], img[src^="data:image/"]').forEach((el) => {
        const r = el.closest('[class*="composer-attachment"], [data-testid*="attachment"]') || el;
        if (!seen.has(r)) { seen.add(r); n += 1; }
      });
      return n;
    };
    const startCount = countChips();
    const waitAttached = async (tries) => {
      for (let i = 0; i < tries; i++) { if (countChips() >= startCount + refs.length) return true; await sleep(250); }
      return false;
    };
    const viaFileInput = async () => {
      let fileInput = document.querySelector('input[type="file"][multiple], input[type="file"]:not([capture])');
      if (!fileInput) {
        const add = document.querySelector('[data-testid="composer-plus-btn"]') ||
          Array.from(document.querySelectorAll("button")).find((b) =>
            /add photos|add files|attach|upload|đính kèm|tải lên|thêm tệp|thêm ảnh/i.test((b.getAttribute("aria-label") || "") + " " + (b.getAttribute("title") || "") + " " + (b.getAttribute("data-testid") || "")));
        if (add) { click(add); await sleep(500); fileInput = document.querySelector('input[type="file"]'); }
      }
      if (!fileInput) return;
      try { fileInput.setAttribute("multiple", "multiple"); } catch (e) {}
      fileInput.files = transfer().files;
      fileInput.dispatchEvent(new Event("input", { bubbles: true }));
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const viaDrop = () => {
      const target = input.closest("form") || input.parentElement || input;
      const dt = transfer();
      const opts = { bubbles: true, cancelable: true, dataTransfer: dt };
      target.dispatchEvent(new DragEvent("dragenter", opts));
      target.dispatchEvent(new DragEvent("dragover", opts));
      target.dispatchEvent(new DragEvent("drop", opts));
    };
    const viaPaste = () => input.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer() }));

    await viaFileInput();
    let attached = await waitAttached(30);
    if (!attached) { viaDrop(); attached = await waitAttached(20); }
    if (!attached) { viaPaste(); attached = await waitAttached(20); }
    if (!attached) return { ok: false, reason: "upload_failed" };

    const cap = window.__PIX_CAPTURE__;
    await sleep(600);
    if (cap) {
      document.querySelectorAll('form img, [class*="composer-attachment"] img, [data-testid*="attachment"] img, a[href*="backend-api/files"]').forEach((el) => {
        const id = cap.fileId(el.src || el.getAttribute("href") || "");
        if (id) cap.inputIds.add(id);
      });
      cap.candidates = cap.candidates.filter((c) => !cap.inputIds.has(c.fileId));
    }
    input = findInput();
    if (!input) return { ok: false, reason: "input_lost" };
  }

  // Wait for any active file upload progress bar in the composer to complete before sending!
  for (let i = 0; i < 60; i++) {
    const scope = input.closest("form") || input.closest('[class*="composer"]') || document;
    const uploading = scope.querySelector('form [role="progressbar"], [class*="composer"] [role="progressbar"], [class*="progressbar"], [class*="uploading"], [aria-label*="Uploading" i], [aria-label*="Đang tải" i]');
    if (!uploading) break;
    await sleep(300);
  }

  setText(input, promptText);
  await sleep(450);
  if (!getText(input)) {
    input = findInput() || input;
    setText(input, promptText);
    await sleep(350);
  }

  const findSend = () => {
    const sel = 'button[data-testid="send-button"], button[data-testid="composer-submit-button"], button[data-testid*="send"], button[aria-label="Send"], button[aria-label="Send prompt"], button[aria-label="Send message"], button[aria-label*="Gửi"], form button[type="submit"]';
    const usable = (b) => b && !b.disabled && visible(b) && !b.closest('[role="dialog"]');
    const form = input.closest("form") || input.closest('[class*="composer"]');
    return (form && Array.from(form.querySelectorAll(sel)).find(usable)) || Array.from(document.querySelectorAll(sel)).find(usable) || null;
  };
  let send = null;
  for (let i = 0; i < 50; i++) {
    send = findSend();
    const uploading = document.querySelector('form [role="progressbar"], [class*="composer"] [role="progressbar"], [class*="uploading"]');
    if (send && !uploading) break;
    await sleep(250);
  }
  if (send) {
    click(send);
  } else {
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
  }
  return { ok: true };
})()
`;

export const FILL_ERRORS: Record<string, string> = {
  input_not_found: "Không tìm thấy ô nhập của ChatGPT. Hãy mở tab ChatGPT kiểm tra đã đăng nhập chưa.",
  upload_failed: "Không tải được ảnh lên ChatGPT (đã thử chọn file, kéo thả và dán). Hãy thử lại.",
  input_lost: "Đã tải ảnh lên nhưng không tìm lại được ô nhập của ChatGPT.",
};

/**
 * Returns new generated image candidates and accurate generation status WITHOUT
 * clicking any image thumbnails (which in ChatGPT's 2026 UI opens the image editor modal).
 */
export const POLL_SCRIPT = (multi: boolean, _step: number) => String.raw`
(() => {
  const cap = window.__PIX_CAPTURE__;
  if (!cap) return { candidates: [], generating: false, missing: true };

  // Gently scroll galleries/main thread so lazy blob: thumbnails populate, NEVER clicking them
  if (${multi}) {
    document.querySelectorAll('main div[class*="overflow"], [class*="gallery"], [class*="carousel"]').forEach((el) => {
      try {
        if (el.scrollHeight > el.clientHeight + 4) el.scrollTop = el.scrollHeight;
        if (el.scrollWidth > el.clientWidth + 4) el.scrollLeft = el.scrollWidth;
      } catch (e) {}
    });
  }

  // Priority 1: ChatGPT 2026 generated image selectors (gallery strip + single preview + response body)
  const genImgs = Array.from(document.querySelectorAll(
    'button[aria-label^="Show generated image"] img, button[aria-label*="generated image" i] img, button[aria-label*="hình ảnh" i] img, button[data-testid="generated-image-preview"] img, [data-response-body] img, [data-message-author-role="assistant"] img'
  ));
  genImgs.forEach((img) => cap.inspect(img));

  // Priority 2: General assistant article images & file download links
  document.querySelectorAll('article img, [data-testid^="conversation-turn-"] img').forEach((img) => cap.inspect(img));
  document.querySelectorAll('main a[href*="backend-api/files"], main a[href*="oaiusercontent"], main a[href*="estuary"]').forEach((a) => {
    if (cap.inUserTurn(a) || !cap.isAfterBaselineUser(a)) return;
    cap.emit({ url: a.href, fileId: cap.fileId(a.href) }, "link");
  });

  const candidates = cap.candidates.splice(0);

  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  // Accurate ChatGPT 2026 busy/idle check:
  // Stop button is visible ONLY while ChatGPT is actively streaming/generating.
  const stopButton = Array.from(document.querySelectorAll(
    'button[data-testid="stop-button"], button[aria-label="Stop"], button[aria-label*="Stop streaming" i], button[aria-label*="Stop generating" i], button[aria-label*="Dừng"]'
  )).some(visible);

  const sendReady = Array.from(document.querySelectorAll(
    'button[data-testid="send-button"], button[aria-label="Send"], button[aria-label="Send prompt"], button[aria-label="Send message"], button[aria-label*="Gửi"]'
  )).some((el) => visible(el) && !el.disabled);

  const idleVoice = Array.from(document.querySelectorAll(
    'button[aria-label="Start Voice"], button[aria-label="Start voice mode"], button[data-testid="composer-speech-button"]'
  )).some((el) => visible(el) && !el.disabled);

  // Scope streaming/shimmer indicators to the assistant turn after the latest user message
  const users = cap.getUserElements ? cap.getUserElements() : [];
  const lastUser = users[users.length - 1] || null;
  const assistantBodies = Array.from(document.querySelectorAll('[data-message-author-role="assistant"], [data-response-body]'))
    .filter((el) => !lastUser || Boolean(lastUser.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
  const lastTurn = assistantBodies[assistantBodies.length - 1] || null;

  const turnBusy = lastTurn
    ? Boolean((lastTurn.closest('article, [data-testid^="conversation-turn-"]') || lastTurn).querySelector(
        '.result-streaming, [class*="result-streaming"], [aria-busy="true"], [class*="shimmer"], [class*="generating"]'
      ))
    : false;

  const lastTextRaw = (lastTurn && (lastTurn.innerText || lastTurn.textContent)) || "";
  const hasNewReply = Boolean(lastTurn) || candidates.length > 0;

  // Before any reply element mounts right after hitting Send, treat as generating unless idle controls returned after a reply
  const composerIdle = !stopButton && (sendReady || idleVoice);
  const generating = stopButton || turnBusy || (!hasNewReply && !composerIdle);

  return { candidates, generating, hasNewReply, assistantText: lastTextRaw.slice(-1200) };
})()
`;

/** Downloads an image (blob: or https:) inside the ChatGPT page as a data URL and verifies real dimensions via createImageBitmap. */
export const FETCH_IMAGE_SCRIPT = (url: string) => String.raw`
(async () => {
  try {
    const res = await fetch(${JSON.stringify(url)}, ${url.startsWith("blob:") ? "{}" : '{ credentials: "include" }'});
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob || blob.size < 512 || (blob.type && !blob.type.startsWith("image/"))) return null;
    try {
      const bmp = await createImageBitmap(blob);
      const w = bmp.width;
      const h = bmp.height;
      bmp.close();
      if (w < 48 || h < 48) return null;
    } catch (e) {}
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === "string" && reader.result.startsWith("data:image/") ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch (e) { return null; }
})()
`;
