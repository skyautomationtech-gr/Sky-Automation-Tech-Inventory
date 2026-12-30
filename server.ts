import express, { type Request, type Response } from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { handleImageKitAuthRequest } from "./api/_imagekit.js";
import {
  applyCorsHeaders,
  handleEmailStatus,
  handleSendOtpRequest,
  handleSendWelcomeRequest,
} from "./api/_smtp.js";
import {
  handleCheckProofRequest,
  handleVerifyOtpRequest,
} from "./api/_authProof.js";

async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  app.use("/api", express.json({ limit: "32kb" }));

  app.all("/api/email/status", (req: Request, res: Response) => {
    const corsAllowed = applyCorsHeaders(req, res, "GET, OPTIONS");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") {
      res.setHeader("Allow", "GET, OPTIONS");
      res.status(corsAllowed ? 204 : 403).end();
      return;
    }
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET, OPTIONS");
      res.status(405).json({ ok: false, code: "METHOD_NOT_ALLOWED", error: "Method not allowed" });
      return;
    }
    if (!corsAllowed) {
      res.status(403).json({ ok: false, code: "FORBIDDEN_ORIGIN", error: "Cross-origin requests are not allowed." });
      return;
    }
    const result = handleEmailStatus();
    res.status(result.status).json(result.body);
  });

  app.all("/api/email/send-otp", async (req: Request, res: Response) => {
    const corsAllowed = applyCorsHeaders(req, res, "POST, OPTIONS");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") {
      res.setHeader("Allow", "POST, OPTIONS");
      res.status(corsAllowed ? 204 : 403).end();
      return;
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST, OPTIONS");
      res.status(405).json({ success: false, code: "METHOD_NOT_ALLOWED", error: "Method not allowed" });
      return;
    }
    if (!corsAllowed) {
      res.status(403).json({ success: false, code: "FORBIDDEN_ORIGIN", error: "Cross-origin requests are not allowed." });
      return;
    }
    const result = await handleSendOtpRequest(req, req.body);
    res.status(result.status).json(result.body);
  });

  app.all("/api/email/send-welcome", async (req: Request, res: Response) => {
    const corsAllowed = applyCorsHeaders(req, res, "POST, OPTIONS");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") {
      res.setHeader("Allow", "POST, OPTIONS");
      res.status(corsAllowed ? 204 : 403).end();
      return;
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST, OPTIONS");
      res.status(405).json({ success: false, code: "METHOD_NOT_ALLOWED", error: "Method not allowed" });
      return;
    }
    if (!corsAllowed) {
      res.status(403).json({ success: false, code: "FORBIDDEN_ORIGIN", error: "Cross-origin requests are not allowed." });
      return;
    }
    const result = await handleSendWelcomeRequest(req, req.body);
    res.status(result.status).json(result.body);
  });

  app.all("/api/auth/verify-otp", async (req: Request, res: Response) => {
    const corsAllowed = applyCorsHeaders(req, res, "POST, OPTIONS");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") {
      res.setHeader("Allow", "POST, OPTIONS");
      res.status(corsAllowed ? 204 : 403).end();
      return;
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST, OPTIONS");
      res.status(405).json({ success: false, code: "METHOD_NOT_ALLOWED", error: "Method not allowed" });
      return;
    }
    if (!corsAllowed) {
      res.status(403).json({ success: false, code: "FORBIDDEN_ORIGIN", error: "Cross-origin requests are not allowed." });
      return;
    }
    const result = await handleVerifyOtpRequest(req, req.body);
    res.status(result.status).json(result.body);
  });

  app.all("/api/auth/check-proof", async (req: Request, res: Response) => {
    const corsAllowed = applyCorsHeaders(req, res, "POST, OPTIONS");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") {
      res.setHeader("Allow", "POST, OPTIONS");
      res.status(corsAllowed ? 204 : 403).end();
      return;
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST, OPTIONS");
      res.status(405).json({ valid: false, code: "METHOD_NOT_ALLOWED", error: "Method not allowed" });
      return;
    }
    if (!corsAllowed) {
      res.status(403).json({ valid: false, code: "FORBIDDEN_ORIGIN", error: "Cross-origin requests are not allowed." });
      return;
    }
    const result = await handleCheckProofRequest(req, req.body);
    res.status(result.status).json(result.body);
  });

  app.all("/api/imagekit-auth", async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "OPTIONS") {
      res.setHeader("Allow", "GET, POST, OPTIONS");
      res.status(204).end();
      return;
    }
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST, OPTIONS");
      res.status(405).json({ ok: false, code: "METHOD_NOT_ALLOWED", error: "Method not allowed" });
      return;
    }
    const result = await handleImageKitAuthRequest(req);
    res.status(result.status).json(result.body);
  });

  app.all("/api/*", (_req: Request, res: Response) => {
    res.status(404).json({ error: "API route not found" });
  });

  app.use("/api", (err: unknown, _req: Request, res: Response, next: (e?: unknown) => void) => {
    if (err instanceof SyntaxError && typeof err === "object" && err !== null && "body" in err) {
      res.status(400).json({ success: false, code: "INVALID_BODY", error: "Invalid JSON request payload." });
      return;
    }
    next(err);
  });

  // Vite middleware for development; static SPA serving for production preview
  if (process.env.NODE_ENV !== "production") {
    const isHmrDisabled = process.env.DISABLE_HMR === "true";
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: isHmrDisabled ? false : undefined,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
