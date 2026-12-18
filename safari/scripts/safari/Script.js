const chinese = navigator.language.startsWith("zh")
document.documentElement.lang = chinese ? "zh-CN" : "en"
const settings = document.getElementById("settings")
settings.textContent = chinese ? "打开 Safari 设置" : "Open Safari Settings"
settings.addEventListener("click", () => {
  window.webkit.messageHandlers.controller.postMessage("open-preferences")
})

const releases = document.getElementById("releases")
releases.textContent = chinese ? "查看发布版本" : "View releases"
releases.addEventListener("click", () => {
  window.webkit.messageHandlers.controller.postMessage("open-releases")
})

// Called by the Safari Web Extension Packager's shared view controller.
window.show = (platform, enabled) => {
  settings.hidden = platform !== "mac"
  releases.hidden = platform !== "mac"
  const usage = chinese
    ? "在 Safari 中打开网页，允许陪读蛙访问该网站，选择「翻译网页」。"
    : "Open a page in Safari, allow ReadFrog to access the site and choose Translate Page."
  let setup = ""
  if (platform === "ios") {
    setup = chinese
      ? "在「设置 → App → Safari 浏览器 → 扩展」中启用陪读蛙。"
      : "Enable ReadFrog in Settings → Apps → Safari → Extensions."
  } else if (!enabled) {
    setup = chinese
      ? "在 Safari 设置的「扩展」中启用陪读蛙。"
      : "Turn on ReadFrog in Safari Settings → Extensions."
  }
  document.getElementById("instructions").textContent = [setup, usage].join(" ").trim()
}
