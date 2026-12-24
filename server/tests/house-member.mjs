/**
 * Every guest order belongs to a signed-in member, so a test that only needs
 * *an* order placed gets one house member: the first anonymous POST to an
 * order route registers them (switching guest accounts on for it, off again
 * if the test had them off) and the member's token rides along. A request that
 * already names a customer token stays as it is.
 */
export function withHouseMember(app, adminToken = "test-admin-token") {
  const inject = app.inject.bind(app);
  let token = null;
  app.inject = async (options, ...rest) => {
    const url = typeof options === "string" ? options : options?.url ?? "";
    const isOrder = options?.method === "POST" && /^\/api\/(orders|guest\/orders)(\?|$)/.test(url);
    const headers = options?.headers ?? {};
    const named = Object.keys(headers).some((name) => name.toLowerCase() === "x-customer-token");
    if (!isOrder || named || options.houseMember === false) return inject(options, ...rest);
    if (!token) {
      const admin = { "x-admin-token": adminToken };
      const was = (await inject({ method: "GET", url: "/api/admin/settings", headers: admin })).json().customerAccounts;
      if (!was) await inject({ method: "PUT", url: "/api/admin/settings", headers: admin, payload: { customerAccounts: true } });
      const registered = await inject({ method: "POST", url: "/api/customer/register", payload: { email: "+43 660 5550100", name: "Haus Gast", password: "house-member-7q" }, remoteAddress: "198.51.100.77" });
      token = registered.json().token;
      if (!was) await inject({ method: "PUT", url: "/api/admin/settings", headers: admin, payload: { customerAccounts: false } });
    }
    return inject({ ...options, headers: { ...headers, "x-customer-token": token } }, ...rest);
  };
  return app;
}
