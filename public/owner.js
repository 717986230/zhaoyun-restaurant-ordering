(function () {
  "use strict";
  var KEY = "zy_owner_token";
  var $ = function (id) { return document.getElementById(id); };
  var token = sessionStorage.getItem(KEY) || "";

  function say(text, bad) {
    var el = $("msg");
    el.textContent = text || "";
    el.className = "msg" + (bad ? " err" : "");
  }

  function call(method, path, body) {
    var headers = { "content-type": "application/json" };
    if (token) headers["x-admin-token"] = token;
    return fetch(path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined })
      .then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (json) {
          if (!response.ok) throw new Error(json.error || ("错误 " + response.status));
          return json;
        });
      });
  }

  function cell(row, text) {
    var td = document.createElement("td");
    td.textContent = text;
    row.appendChild(td);
    return td;
  }

  function euro(cents) { return (cents / 100).toFixed(2) + " €"; }

  function render(tenants) {
    var rows = $("rows");
    rows.textContent = "";
    tenants.forEach(function (tenant) {
      var tr = document.createElement("tr");
      if (tenant.status !== "active") tr.className = "off";
      cell(tr, tenant.name + " (" + tenant.slug + ")");
      cell(tr, tenant.status === "active" ? "营业中" : "已停用");
      var s = tenant.stats;
      cell(tr, String(s.orders24h));
      cell(tr, euro(s.salesCents24h));
      cell(tr, s.lastOrderAt ? new Date(s.lastOrderAt).toLocaleString() : "—");
      cell(tr, String(s.products));
      cell(tr, String(s.accounts));
      cell(tr, String(s.guests));
      var td = document.createElement("td");
      if (tenant.id !== "t_default") {
        var button = document.createElement("button");
        button.type = "button";
        var disabling = tenant.status === "active";
        button.textContent = disabling ? "停用" : "恢复";
        button.addEventListener("click", function () {
          var ask = disabling ? "停用后这家店的员工和顾客都无法使用，数据保留。确定停用「" + tenant.name + "」？" : "恢复「" + tenant.name + "」？";
          if (!window.confirm(ask)) return;
          call("PATCH", "/api/admin/tenants/" + encodeURIComponent(tenant.id), { status: disabling ? "disabled" : "active" })
            .then(load).catch(function (error) { say(error.message, true); });
        });
        td.appendChild(button);
      }
      tr.appendChild(td);
      rows.appendChild(tr);
    });
  }

  function load() {
    say("");
    return call("GET", "/api/admin/tenants").then(function (json) {
      $("login").hidden = true;
      $("app").hidden = false;
      render(json.tenants);
    }).catch(function (error) {
      token = "";
      sessionStorage.removeItem(KEY);
      $("app").hidden = true;
      $("login").hidden = false;
      say(error.message, true);
    });
  }

  $("login").addEventListener("submit", function (event) {
    event.preventDefault();
    token = "";
    call("POST", "/api/account/sign-in", { login: $("login-name").value.trim(), password: $("login-pass").value })
      .then(function (json) {
        token = json.token;
        sessionStorage.setItem(KEY, token);
        $("login-pass").value = "";
        return load();
      }).catch(function (error) { say(error.message, true); });
  });

  $("logout").addEventListener("click", function () {
    call("POST", "/api/account/sign-out").catch(function () {});
    token = "";
    sessionStorage.removeItem(KEY);
    $("app").hidden = true;
    $("login").hidden = false;
  });

  $("create").addEventListener("submit", function (event) {
    event.preventDefault();
    var slug = $("c-slug").value.trim().toLowerCase();
    var email = $("c-email").value.trim();
    $("invite").textContent = "";
    call("POST", "/api/admin/tenants", { slug: slug, name: $("c-name").value.trim() })
      .then(function (created) {
        var invite = { tenantId: created.tenant.id, login: $("c-login").value.trim() };
        if (email) invite.email = email;
        return call("POST", "/api/account/invite", invite).then(function (json) {
          var line = json.token ? "邀请链接（只显示这一次，发给店主）：" : "邀请已发到店主邮箱。链接：";
          $("invite").textContent = line + " " + json.inviteUrl + "　菜单链接： " + location.origin + "/?restaurant=" + slug;
          $("create").reset();
          return load();
        });
      }).catch(function (error) { say(error.message, true); });
  });

  if (token) load(); else $("login").hidden = false;
})();
