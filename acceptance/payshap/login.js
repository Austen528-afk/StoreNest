document.querySelector("form").onsubmit = async (event) => {
  event.preventDefault();
  const field = document.querySelector("input");
  try {
    const result = await fetch("/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-storenest": "acceptance",
      },
      body: JSON.stringify({ code: field.value.trim() }),
    });
    field.value = "";
    if (result.ok) return location.replace("/");
    document.querySelector("p[role]").textContent =
      result.status === 429
        ? "Wait one minute and try again."
        : "Check your owner code.";
  } catch {
    document.querySelector("p[role]").textContent = "Connection unavailable.";
  }
};
