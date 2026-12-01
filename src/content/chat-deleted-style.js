// Look of kept deleted messages (see src/inject/chat-deleted.js): instead of
// Kick's moderator style (text struck through + " (Deleted)"), the row gets a
// faint red background and the name/message are dimmed. "AI Mod", the violated
// rule and "(Banned)" / "(Timed out)" stay as they are.
//
// A deleted row renders as
//   <span class="text-neutral leading-[1.55]">
//     <span class="line-through">message</span>
//     <span class="font-semibold"> (Deleted) [AI Mod] [rule]</span>
//   </span>
// next to the badges/username and ": ". The background and the message are
// plain CSS, which keeps working while the virtualized chat recycles rows. The
// script marks two things: the "(Deleted)" label (CSS can't tell it from
// "(Banned)" by its text) and the element holding badges/username/message
// (CSS could only find it with an unconstrained :has(), which is slow on every
// page). Marks are re-checked whenever a marked row or a struck message changes.
(() => {
  if (window.top !== window) return;

  const ROOT_CLASS = "kt-keep-deleted";
  const LABEL_CLASS = "kt-deleted-label";
  const ROW_CLASS = "kt-deleted-row"; // the element holding badges, username and the struck message
  const MSG = "span.leading-\\[1\\.55\\]";
  const STRUCK = `${MSG} > .line-through`;

  const style = document.createElement("style");
  style.textContent = `
    html.${ROOT_CLASS} [data-index]:has(${STRUCK}) > .group {
      background: rgba(229, 72, 77, 0.12);
      border-radius: 6px;
    }
    html.${ROOT_CLASS} ${MSG}:has(> .line-through) { color: inherit; }
    html.${ROOT_CLASS} ${STRUCK} { text-decoration: none; opacity: 0.45; }
    /* badges, username and ": " next to the message. Marked by update() instead
       of ":has(> ${STRUCK}) > :not(...)": a :has() whose subject is any element
       made Chrome evaluate it for nearly every element on every style
       recalculation, on every Kick page (measured: about +500 ms of long frames
       while a category page loads ~100 cards). */
    html.${ROOT_CLASS} .${ROW_CLASS} > :not(${MSG}) { opacity: 0.45; }
    /* hide the " (Deleted)" text but keep the AI Mod / rule badges inside it */
    html.${ROOT_CLASS} .${LABEL_CLASS} { font-size: 0 !important; }
    html.${ROOT_CLASS} .${LABEL_CLASS} > * {
      font-size: calc(var(--chatroom-font-size) - 2px);
      margin-left: 4px;
    }
  `;
  (document.head || document.documentElement).appendChild(style);

  const isDeletedLabel = (el) => {
    const t = el.firstChild;
    return t?.nodeType === Node.TEXT_NODE && t.nodeValue.replace(/\u00a0/g, " ").trim() === "(Deleted)";
  };

  let enabled = false;
  let scheduled = false;

  const update = () => {
    scheduled = false;
    document.documentElement.classList.toggle(ROOT_CLASS, enabled);
    // Rows get reused for other messages, so re-check labels marked earlier.
    for (const el of document.querySelectorAll(`.${LABEL_CLASS}`)) {
      if (!enabled || !isDeletedLabel(el)) el.classList.remove(LABEL_CLASS);
    }
    const holdsStruck = (row) =>
      [...row.children].some((msg) => msg.matches(MSG) && [...msg.children].some((c) => c.classList.contains("line-through")));
    for (const el of document.querySelectorAll(`.${ROW_CLASS}`)) {
      if (!enabled || !holdsStruck(el)) el.classList.remove(ROW_CLASS);
    }
    if (!enabled) return;
    for (const struck of document.querySelectorAll(STRUCK)) {
      const msg = struck.parentElement;
      msg.parentElement?.classList.add(ROW_CLASS);
      for (const el of msg.children) {
        if (el !== struck && isDeletedLabel(el)) el.classList.add(LABEL_CLASS);
      }
    }
  };

  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(update);
  };

  // The chat mutates constantly, so the observer only schedules an update for
  // changes that can add or remove a "(Deleted)" label: no document queries
  // here, just a look at the records themselves.
  const DELETED = "(Deleted)";
  const mayMatter = (rec) => {
    const target = rec.target;
    if (rec.type === "characterData") {
      // Text that now says "(Deleted)", or text inside a marked label/row (recycled row).
      return target.data.includes(DELETED) || !!target.parentElement?.closest(`.${LABEL_CLASS},.${ROW_CLASS}`);
    }
    // A marked label's content was replaced, or something inside a marked row changed.
    if (target.closest?.(`.${LABEL_CLASS},.${ROW_CLASS}`)) return true;
    for (const node of rec.addedNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.data.includes(DELETED)) return true;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.matches(".line-through") || node.querySelector(".line-through")) return true;
        if (node.textContent.includes(DELETED)) return true;
      }
    }
    // A struck message (or a marked row) left: its row may need unmarking.
    for (const node of rec.removedNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      if (node.matches(`.line-through,.${ROW_CLASS}`) || node.querySelector(`.line-through,.${ROW_CLASS}`)) return true;
    }
    return false;
  };

  new MutationObserver((records) => {
    if (!enabled || scheduled) return;
    if (records.some(mayMatter)) schedule();
  }).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  const apply = (s) => {
    enabled = !!s.keepDeletedMessages;
    schedule();
  };
  ktOnSettings(apply);
})();
