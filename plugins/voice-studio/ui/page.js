// The studio on a page of its own (page.html), as the setup opens it (?from=setup).
window.KeplerVoiceStudio.mount(document.getElementById("root"), { from: new URLSearchParams(location.search).get("from") });
