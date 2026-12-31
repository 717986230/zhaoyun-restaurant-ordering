(function () {
  "use strict";
  var token = new URLSearchParams(location.search).get("token") || "";
  var msg = document.getElementById("msg");
  function say(text, bad) { msg.textContent = text; msg.className = "msg" + (bad ? " err" : ""); }
  if (!token) { document.getElementById("form").hidden = true; say("链接无效 / Ungültiger Link", true); return; }
  // The one-time link leaves the address bar at once.
  history.replaceState(null, "", location.pathname);
  document.getElementById("show").addEventListener("change", function (event) {
    var type = event.target.checked ? "text" : "password";
    document.getElementById("p1").type = type;
    document.getElementById("p2").type = type;
  });
  document.getElementById("form").addEventListener("submit", function (event) {
    event.preventDefault();
    var one = document.getElementById("p1").value;
    if (one !== document.getElementById("p2").value) { say("两次不一样 / Passwörter stimmen nicht überein", true); return; }
    fetch("/api/account/set-password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: token, password: one }) })
      .then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (json) {
          if (!response.ok) throw new Error(json.error || ("错误 " + response.status));
          document.getElementById("form").hidden = true;
          document.getElementById("done").hidden = false;
          say("密码已设置，现在可以登录。/ Passwort gesetzt, Sie können sich jetzt anmelden.", false);
        });
      }).catch(function (error) { say(error.message, true); });
  });
})();
