// Adds a copy button to every command block. The page works without it.
const { copy, copied } = document.body.dataset;
if (navigator.clipboard) {
  for (const box of document.querySelectorAll(".cmd")) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = copy;
    button.addEventListener("click", async () => {
      await navigator.clipboard.writeText(box.querySelector("pre").innerText.trim());
      button.textContent = copied;
      setTimeout(() => (button.textContent = copy), 1500);
    });
    box.append(button);
  }
}
