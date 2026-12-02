import OwnerDashboard from "./OwnerDashboard";
import React, {
  useCallback,
  useEffect,
  useState,
} from "react";

import { createRoot } from "react-dom/client";
import "./styles.css";

const currency = new Intl.NumberFormat("en-LK", {
  style: "currency",
  currency: "LKR",
});

function money(cents) {
  return currency.format((cents || 0) / 100);
}

function dateTime(value) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Colombo",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function today() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Colombo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());

  const values = Object.fromEntries(
    parts.map((part) => [
      part.type,
      part.value,
    ]),
  );

  return (
    `${values.year}-${values.month}` +
    `-${values.day}`
  );
}

function orderNumber(order) {
  const value =
    Number.isSafeInteger(order.dailyNumber) &&
    order.dailyNumber > 0
      ? String(order.dailyNumber)
      : String(
          order.orderNumber ?? "",
        ).replace(/^\d{8}-/, "");

  if (!/^\d+$/.test(value)) {
    return "Pending sync";
  }

  return (
    "#" +
    value
      .replace(/^0+(?=\d)/, "")
      .padStart(5, "0")
  );
}

async function api(path, options = {}) {
  const response = await fetch(`/api/${path}`, {
    credentials: "same-origin",
    ...options,

    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },

    signal:
      options.signal ||
      AbortSignal.timeout(20000),
  });

  const body = await response
    .json()
    .catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      body.error ||
      "Unable to complete the request.",
    );

    error.status = response.status;

    throw error;
  }

  return body;
}

function Brand() {
  return (
    <div className="brand">
      <img
        src="/selani-logo.png"
        alt=""
        onError={(event) => {
          event.currentTarget.style.display =
            "none";
        }}
      />

      <div>
        <strong>SELANI</strong>
        <span>OWNER PORTAL</span>
      </div>
    </div>
  );
}

function Login({ onLogin, initialError }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [error, setError] = useState(
    initialError || "",
  );

  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();

    setBusy(true);
    setError("");

    try {
      const result = await api("login", {
        method: "POST",

        body: JSON.stringify({
          email,
          password,
        }),
      });

      setPassword("");
      onLogin(result.owner);
    } catch (failure) {
      setError(
        failure.message ||
        "Connection failed. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-story">
        <Brand />

        <div className="story-copy">
          <p className="eyebrow">
            SELANI RESTAURANT
          </p>

          <h1>
            A clear view of
            <br />
            your restaurant.
          </h1>

          <p>
            Your sales, orders and daily performance.
            <br />
            Wherever the day takes you.
          </p>

          <div className="story-rule" />

          <span>
            Thoughtfully served. Clearly reported.
          </span>
        </div>

        <small>Powered by CMNexa</small>
      </section>

      <section className="login-panel">
        <form
          className="login-form"
          onSubmit={submit}
        >
          <p className="eyebrow">
            WELCOME BACK
          </p>

          <h2>Owner sign in</h2>

          <p className="muted">
            Sign in to view your restaurant’s sales.
          </p>

          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}

          <label htmlFor="email">
            Email address
          </label>

          <input
            id="email"
            type="email"
            autoComplete="username"
            required
            maxLength={254}
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
          />

          <label htmlFor="password">
            Password
          </label>

          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            maxLength={128}
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
            }}
          />

          <button
            className="primary"
            disabled={busy}
          >
            {busy ? "Signing in…" : "Sign in"}
            <span aria-hidden="true">→</span>
          </button>

          <p className="login-note">
            Private access for the restaurant owner.
          </p>
        </form>
      </section>
    </main>
  );
}

function Dashboard({ owner, onLogout }) {
  return <OwnerDashboard owner={owner} onLogout={onLogout} api={api} />;
}

function App() {
  const [owner, setOwner] = useState(null);
  const [booting, setBooting] = useState(true);
  const [error, setError] = useState("");

  const logout = useCallback(() => {
    setOwner(null);
  }, []);

  useEffect(() => {
    let active = true;

    api("me")
      .then((result) => {
        if (active) {
          setOwner(result.owner);
        }
      })
      .catch((failure) => {
        if (
          active &&
          failure.status !== 401
        ) {
          setError(
            "Reporting service unavailable. Please try signing in again.",
          );
        }
      })
      .finally(() => {
        if (active) {
          setBooting(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  if (booting) {
    return (
      <div className="boot" role="status">
        Opening Selani Owner Portal…
      </div>
    );
  }

  return owner ? (
    <Dashboard
      owner={owner}
      onLogout={logout}
    />
  ) : (
    <Login
      onLogin={setOwner}
      initialError={error}
    />
  );
}

createRoot(
  document.getElementById("root"),
).render(<App />);

// SELANI_DAILY_ORDERS_V1

// SELANI_CREDIT_BILLING_V1

// SELANI_OWNER_REPORTS_V2
