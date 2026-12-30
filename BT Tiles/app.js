/* Shared client helpers for the Balaji Group pages (talks to the backend API). */

const BT = (function () {

    async function request(method, url, body) {

        const options = {
            method: method,
            credentials: "same-origin",
            headers: {}
        };

        if (body !== undefined) {
            options.headers["Content-Type"] = "application/json";
            options.body = JSON.stringify(body);
        }

        let response;

        try {
            response = await fetch(url, options);
        } catch (error) {
            throw new Error("Unable to reach the server. Please try again.");
        }

        let data = null;

        try {
            data = await response.json();
        } catch (error) {
            data = null;
        }

        if (!response.ok) {
            const err = new Error(
                (data && data.error) || "Request failed (" + response.status + ")."
            );
            err.status = response.status;
            throw err;
        }

        return data;
    }

    const api = {
        get: url => request("GET", url),
        post: (url, body) => request("POST", url, body || {}),
        put: (url, body) => request("PUT", url, body || {}),
        del: url => request("DELETE", url)
    };

    function addLogoutButton(session) {

        const button = document.createElement("button");

        button.type = "button";
        button.textContent = "LOGOUT";
        button.style.cssText =
            "position:fixed;bottom:16px;right:16px;z-index:1000;padding:8px 14px;" +
            "border:1px solid rgba(255,255,255,.7);border-radius:8px;" +
            "background:rgba(120,0,0,.9);color:#fff;font:700 11px 'Segoe UI',Arial,sans-serif;" +
            "letter-spacing:1px;cursor:pointer";

        button.addEventListener("click", logout);
        document.body.appendChild(button);

        if (session.role === "admin") {

            const back = document.createElement("button");

            back.type = "button";
            back.textContent = "← ADMIN PANEL";
            back.style.cssText = button.style.cssText.replace("right:16px", "right:106px");

            back.addEventListener("click", function () {
                window.location.href = "Admin.html";
            });

            document.body.appendChild(back);
        }
    }

    /* Shared header (same look as Home / Add Member) for pages with an older header. */
    function mountHeader() {

        if (document.querySelector(".bt-header") || document.querySelector(".header-top") || !document.body) return;

        const pages = [
            ["Home.html", "HOME"], ["Addmember.html", "ADD MEMBER"], ["Viewmember.html", "VIEW MEMBER"],
            ["Leaderboard.html", "LEADERBOARD"], ["Trip.html", "TRIP ELIGIBILITY"]
        ];
        const current = location.pathname.split("/").pop().toLowerCase();

        const style = document.createElement("style");
        style.textContent =
            ".bt-header{width:100%;padding:15px 2%;background:linear-gradient(120deg,#650000,#a80000,#d41414);" +
            "background-size:200% 200%;animation:btGradient 7s ease infinite;display:flex;flex-direction:column;gap:18px;" +
            "box-shadow:0 5px 18px rgba(0,0,0,.2);color:#fff;font-family:'Segoe UI',Arial,sans-serif;box-sizing:border-box}" +
            "@keyframes btGradient{0%{background-position:0% 50%}50%{background-position:100% 50%}100%{background-position:0% 50%}}" +
            ".bt-header *{box-sizing:border-box;font-family:'Segoe UI',Arial,sans-serif}" +
            ".bt-top{display:flex;justify-content:space-between;align-items:center;gap:15px}" +
            ".bt-logo-section{display:flex;align-items:center;gap:15px}" +
            ".bt-logo{width:65px;height:65px;border-radius:50%;object-fit:cover;border:3px solid #fff;box-shadow:0 4px 12px rgba(0,0,0,.3)}" +
            ".bt-brand h1{margin:0;font-size:25px;letter-spacing:2px;font-weight:800;color:#fff}" +
            ".bt-brand p{margin:4px 0 0;font-size:11px;letter-spacing:2px;opacity:.9;color:#fff}" +
            ".bt-user{display:flex;align-items:center;gap:15px;flex-wrap:wrap}" +
            ".bt-box{background:rgba(255,255,255,.15);border:1px solid rgba(255,255,255,.3);padding:11px 18px;border-radius:14px;" +
            "backdrop-filter:blur(10px);box-shadow:0 4px 12px rgba(0,0,0,.12);transition:.3s ease}" +
            ".bt-box:hover{transform:translateY(-3px);background:rgba(255,255,255,.23)}" +
            ".bt-label{font-size:10px;letter-spacing:1.5px;text-transform:uppercase;opacity:.8;margin-bottom:4px}" +
            ".bt-value{font-size:15px;font-weight:700}" +
            ".bt-nav{width:100%;display:flex;justify-content:center;align-items:center;gap:34px;flex-wrap:wrap;" +
            "padding-top:14px;border-top:1px solid rgba(255,255,255,.22)}" +
            ".bt-nav a{position:relative;color:rgba(255,255,255,.85);padding:10px 2px;font-size:12px;font-weight:650;" +
            "letter-spacing:1px;text-decoration:none;transition:.25s ease;white-space:nowrap}" +
            ".bt-nav a::after{content:'';position:absolute;left:0;bottom:3px;width:0;height:2px;background:#fff;transition:width .25s ease}" +
            ".bt-nav a:hover,.bt-nav a.active{color:#fff}" +
            ".bt-nav a:hover::after,.bt-nav a.active::after{width:100%}" +
            "@media(max-width:850px){.bt-top{flex-wrap:wrap}.bt-nav{gap:22px}}" +
            "@media(max-width:650px){.bt-header{padding:18px 15px}.bt-top{justify-content:center;text-align:center}" +
            ".bt-logo-section{justify-content:center}.bt-brand h1{font-size:21px}.bt-brand p{font-size:9px}" +
            ".bt-user{justify-content:center;width:100%}.bt-box{min-width:135px;text-align:center}" +
            ".bt-nav{gap:18px}.bt-nav a{font-size:10px}}";
        document.head.appendChild(style);

        const header = document.createElement("div");
        header.className = "bt-header";
        header.innerHTML =
            '<div class="bt-top"><div class="bt-logo-section">' +
            '<img src="Logo.jpeg" alt="Balaji Group Logo" class="bt-logo">' +
            '<div class="bt-brand"><h1>BALAJI GROUP</h1><p>CONTRACTOR REWARDS PROGRAM</p></div></div>' +
            '<div class="bt-user"><div class="bt-box"><div class="bt-label">Welcome</div><div class="bt-value" id="welcomeUser">User</div></div>' +
            '<div class="bt-box"><div class="bt-label">Selected Branch</div><div class="bt-value" id="welcomeBranch">Branch</div></div></div></div>' +
            '<nav class="bt-nav">' + pages.map(function (p) {
                return '<a href="' + p[0] + '"' + (p[0].toLowerCase() === current ? ' class="active"' : "") + ">" + p[1] + "</a>";
            }).join("") + "</nav>";

        document.querySelectorAll("body > header, body > nav").forEach(function (el) { el.remove(); });
        document.body.insertBefore(header, document.body.firstChild);
    }

    /* Verify the session. Redirects to the login page when it is missing or wrong. */
    async function requireSession(role) {

        let session;

        try {
            session = await api.get("/api/me");
        } catch (error) {
            window.location.replace("login.html");
            return new Promise(function () {});
        }

        if (role && session.role !== role) {
            window.location.replace(session.role === "admin" ? "Admin.html" : "Home.html");
            return new Promise(function () {});
        }

        return session;
    }

    /* Session for the branch workspace pages (needs a branch). */
    async function requireWorkspace() {

        const session = await requireSession();

        if (!session.branch) {
            window.location.replace("Admin.html");
            return new Promise(function () {});
        }

        mountHeader();

        const user = document.getElementById("welcomeUser");
        const branch = document.getElementById("welcomeBranch") ||
            document.getElementById("selectedBranch");

        if (user) user.textContent = session.name;
        if (branch) branch.textContent = session.branch;

        addLogoutButton(session);

        return session;
    }

    async function logout() {

        if (!confirm("Are you sure you want to logout?")) return;

        try {
            await api.post("/api/logout");
        } catch (error) {
            /* Ignore: the user is leaving anyway. */
        }

        sessionStorage.clear();
        window.location.href = "login.html";
    }

    return {
        api: api,
        requireSession: requireSession,
        requireWorkspace: requireWorkspace,
        logout: logout
    };

})();
