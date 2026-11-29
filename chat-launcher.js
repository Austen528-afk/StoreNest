(() => {
  let messagingCentrePromise = null;
  function ensureMessagingCentre() {
    if (window.StoreNestMessagingCentreLoaded) return Promise.resolve();
    if (messagingCentrePromise) return messagingCentrePromise;
    const stylesheet = new Promise((resolve) => {
      if (document.querySelector('link[href="/messaging-centre.css"]')) { resolve(); return; }
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "/messaging-centre.css";
      link.onload = resolve;
      link.onerror = resolve;
      document.head.append(link);
    });
    const script = new Promise((resolve, reject) => {
      const element = document.createElement("script");
      element.src = "/messaging-centre.js";
      element.async = true;
      element.onload = resolve;
      element.onerror = () => reject(new Error("Chat Centre could not be loaded."));
      document.head.append(element);
    });
    messagingCentrePromise = Promise.all([stylesheet, script]).then(() => {
      window.StoreNestMessagingCentreLoaded = true;
    }).catch((error) => {
      messagingCentrePromise = null;
      throw error;
    });
    return messagingCentrePromise;
  }
  function dispatchAfterMessagingLoad(type) {
    if (window.StoreNestMessagingCentreLoaded) return;
    window.addEventListener(type, (event) => {
      if (window.StoreNestMessagingCentreLoaded) return;
      const detail = event.detail;
      event.stopImmediatePropagation();
      ensureMessagingCentre().then(() => {
        window.dispatchEvent(new CustomEvent(type, { detail }));
      }).catch((error) => console.warn(error.message));
    }, true);
  }

  const mountChatLauncher = () => {
    if (document.getElementById("storenestChatLauncher")) return;

    const launcher = document.createElement("button");
    launcher.id = "storenestChatLauncher";
    launcher.type = "button";
    launcher.className = "storenest-chat-launcher";
    launcher.setAttribute("aria-label", "Open Chat Centre");
    launcher.title = "Chat Centre";
    launcher.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5 7.7 7.7 0 0 1-3.1-.65L4 20l1.55-4.55A7.47 7.47 0 1 1 20 11.5Z"></path></svg><span class="storenest-chat-unread-badge" aria-live="polite" aria-atomic="true" hidden></span>';

    const style = document.createElement("style");
    style.textContent = `
      .storenest-chat-launcher {
        position: fixed;
        right: calc(22px + env(safe-area-inset-right, 0px));
        bottom: calc(22px + env(safe-area-inset-bottom, 0px));
        z-index: 89;
        display: grid;
        place-items: center;
        width: 50px;
        height: 50px;
        padding: 0;
        border: 1px solid #cbd8df;
        border-radius: 15px;
        background: #fff;
        color: #172027;
        box-shadow: 0 4px 13px rgba(23, 32, 39, .16);
        cursor: pointer;
        transition: transform .16s ease, box-shadow .16s ease;
      }
      .storenest-chat-unread-badge {
        position: absolute;
        top: -6px;
        right: -6px;
        z-index: 1;
        min-width: 19px;
        height: 19px;
        padding: 0 4px;
        display: grid;
        place-items: center;
        border: 2px solid #fff;
        border-radius: 99px;
        background: #d84343;
        color: #fff;
        font-size: 10px;
        font-weight: 900;
        line-height: 1;
        box-shadow: 0 1px 3px rgba(0, 0, 0, .14);
      }
      .storenest-chat-unread-badge[hidden] { display: none !important; }
      .storenest-chat-launcher svg {
        width: 29px;
        height: 29px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .storenest-chat-launcher:hover {
        transform: translateY(-2px);
        box-shadow: 0 7px 18px rgba(23, 32, 39, .2);
      }
      .storenest-chat-launcher:focus-visible {
        outline: 3px solid #52cdb0;
        outline-offset: 3px;
      }
      .storenest-chat-launcher[data-loading="true"]::after {
        content: "Opening messages…";
        position: absolute;
        right: calc(100% + 10px);
        top: 50%;
        transform: translateY(-50%);
        padding: 7px 10px;
        border-radius: 8px;
        background: #172027;
        color: #fff;
        font: 600 12px/1.2 system-ui, sans-serif;
        white-space: nowrap;
        pointer-events: none;
      }
      @media (max-width: 600px) {
        .storenest-chat-launcher {
          right: calc(16px + env(safe-area-inset-right, 0px));
          bottom: calc(16px + env(safe-area-inset-bottom, 0px));
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .storenest-chat-launcher { transition: none; }
      }
    `;
    document.head.append(style);
    const unreadBadge = launcher.querySelector(".storenest-chat-unread-badge");
    const updateUnreadCount = (value) => {
      const count = Math.max(0, Math.floor(Number(value) || 0));
      unreadBadge.textContent = count > 99 ? "99+" : String(count);
      unreadBadge.hidden = count === 0;
      const loading = launcher.dataset.loading === "true";
      const label = loading ? "Opening messages" : count ? `Open Chat Centre, ${count} unread message${count === 1 ? "" : "s"}` : "Open Chat Centre";
      launcher.setAttribute("aria-label", label);
      launcher.title = loading ? "Opening messages…" : count ? `Chat Centre (${count} unread message${count === 1 ? "" : "s"})` : "Chat Centre";
    };
    window.addEventListener("storenest:customer-unread-count", (event) => {
      updateUnreadCount(event.detail && event.detail.count);
    });
    updateUnreadCount(window.StoreNestCustomerUnreadCount || 0);
    launcher.addEventListener("click", () => {
      launcher.setAttribute("aria-busy", "true");
      launcher.dataset.loading = "true";
      updateUnreadCount(window.StoreNestCustomerUnreadCount || 0);
      ensureMessagingCentre().then(() => {
        window.dispatchEvent(new CustomEvent("storenest:open-chat-centre"));
      }).catch((error) => console.warn(error.message)).finally(() => {
        launcher.removeAttribute("aria-busy");
        delete launcher.dataset.loading;
        updateUnreadCount(window.StoreNestCustomerUnreadCount || 0);
      });
    });
    document.body.append(launcher);

    dispatchAfterMessagingLoad("storenest:message-business");
    dispatchAfterMessagingLoad("storenest:owner-messages-open");
    const networkAllowsPreload = () => {
      const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      return !(connection && connection.saveData);
    };
    const idlePreloadAllowed = () => {
      if (!networkAllowsPreload()) return false;
      const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      return !connection || !/^(?:slow-2g|2g|3g)$/i.test(connection.effectiveType || "");
    };
    const loadOnIntent = () => {
      if (networkAllowsPreload()) ensureMessagingCentre().catch((error) => console.warn(error.message));
    };
    launcher.addEventListener("pointerenter", loadOnIntent, { once: true });
    launcher.addEventListener("focus", loadOnIntent, { once: true });
    const loadWhenIdle = () => {
      if (document.visibilityState === "hidden" || !idlePreloadAllowed()) return;
      ensureMessagingCentre().catch((error) => console.warn(error.message));
    };
    if ("requestIdleCallback" in window) window.requestIdleCallback(loadWhenIdle, { timeout: 2500 });
    else window.setTimeout(loadWhenIdle, 1500);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountChatLauncher, { once: true });
  } else {
    mountChatLauncher();
  }
})();
