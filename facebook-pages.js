(() => {
  "use strict";
  const el = id => document.getElementById(id);
  const options = el("facebookPageOptions");
  const save = el("facebookPageContinue");
  const change = el("fbChange");
  const selected = el("fbSelected");
  const message = el("facebookPageMessage");
  if (!options) return;

  function person(container, entity, description) {
    const avatar = document.createElement("span");
    avatar.className = "social-page-avatar";
    avatar.textContent = entity.name.trim().slice(0,2).toUpperCase();
    avatar.setAttribute("aria-hidden","true");
    const details = document.createElement(container === selected || container.id === "fbAccount" ? "div" : "span");
    details.className = "social-page-name";
    const title = document.createElement("strong");
    title.textContent = entity.name;
    const subtitle = document.createElement("small");
    subtitle.textContent = description;
    details.append(title,subtitle);
    container.append(avatar,details);
    container.hidden = false;
    if (entity.picture) {
      const img = new Image();
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.onload = () => avatar.replaceWith(img);
      img.src = entity.picture;
    }
  }

  function clear() {
    el("fbPages").hidden = true;
    selected.hidden = options.hidden = change.hidden = save.hidden = true;
    options.disabled = change.disabled = false;
    save.disabled = true;
    selected.replaceChildren();
    options.replaceChildren();
    message.textContent = "";
    save.onclick = change.onclick = null;
  }

  function show(pages, stored, onSave) {
    clear();
    el("fbPages").hidden = false;
    const page = pages.find(item=>item.id===stored);
    if (page) person(selected,page,"Page ID · " + page.id);
    function edit(open) {
      options.hidden = save.hidden = !open || !pages.length;
      change.hidden = !page || pages.length < 2;
      change.textContent = open ? "Cancel change" : "Change Page";
      message.textContent = !pages.length ? "No Pages available. Review Facebook Page permissions and reconnect." :
        open ? (stored && !page ? "Saved Page unavailable. Choose another Page." :
          "Choose a Page and save it here. Facebook permission alone does not select a Page for this business.") :
        "Page verified · " + pages.length + (pages.length===1 ? " Page available" : " Pages available");
      save.disabled = true;
      for (const input of options.querySelectorAll("input")) input.checked = input.value===stored;
    }
    const legend = document.createElement("legend");
    legend.className = "social-visually-hidden";
    legend.textContent = "Available Facebook Pages";
    options.append(legend);
    for (const item of pages) {
      const row = document.createElement("label");
      row.className = "social-page-option";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "facebookPageLive";
      radio.value = item.id;
      radio.onchange = () => { save.disabled = item.id===stored; };
      row.append(radio);
      person(row,item,"Page ID · " + item.id);
      options.append(row);
    }
    edit(!page);
    change.onclick = () => edit(options.hidden);
    save.onclick = () => {
      const choice = options.querySelector("input:checked");
      if (choice && !save.disabled) onSave(choice.value);
    };
  }
  window.StoreNestFacebookPages = {person,clear,show};
})();
