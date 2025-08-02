// Load environment variables
require("dotenv").config();

// server.js
const express = require("express");
const bodyParser = require("body-parser");
const {
  Connection,
  clusterApiUrl,
  LAMPORTS_PER_SOL,
} = require("@solana/web3.js");
const cors = require("cors");

const app = express();
const port = process.env.PORT || 3001;

// Use Helius RPC endpoint for better performance and reliability
const HELIUS_RPC_URL = process.env.HELIUS_RPC_URL;

console.log("🔧 Initializing Solana connection...");
const connection = new Connection(HELIUS_RPC_URL, {
  commitment: "confirmed",
  confirmTransactionInitialTimeout: 60000,
});
console.log("✅ Solana connection initialized");

// Middleware
app.use(
  cors()
  //     {
  //     origin: process.env.ALLOWED_ORIGINS
  //       ? process.env.ALLOWED_ORIGINS.split(",")
  //       : true,
  //     methods: ["POST"],
  //     allowedHeaders: ["Content-Type"],
  //   }
);
app.use(bodyParser.json({ limit: "1mb" }));

// Security headers
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-XSS-Protection", "1; mode=block");
  next();
});

// Request validation middleware
const validateJsonRpc = (req, res, next) => {
  const { jsonrpc, method, id } = req.body;

  if (!jsonrpc || jsonrpc !== "2.0") {
    return res.status(400).json({
      jsonrpc: "2.0",
      error: {
        code: -32600,
        message: "Invalid Request: jsonrpc must be '2.0'",
      },
      id: id || null,
    });
  }

  if (!method || typeof method !== "string") {
    return res.status(400).json({
      jsonrpc: "2.0",
      error: {
        code: -32600,
        message: "Invalid Request: method is required and must be a string",
      },
      id: id || null,
    });
  }

  next();
};

app.post("/", validateJsonRpc, async (req, res) => {
  const { method, id, jsonrpc, params } = req.body;
  const startTime = Date.now();

  // Log incoming requests (optional, can be disabled in production)
  if (process.env.NODE_ENV !== "production") {
    console.log(`[${new Date().toISOString()}] ${method} request received`);
  }

  // Intercept the deprecated getRecentBlockhash method
  if (method === "getRecentBlockhash") {
    try {
      // Get latest blockhash with commitment level
      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash("confirmed");

      // Get current slot
      const slot = await connection.getSlot("confirmed");

      // Calculate more accurate fee using getFeeForMessage or use a reasonable default
      let lamportsPerSignature = 5000; // Default fallback

      try {
        // Try to get more accurate fee calculation
        const recentPrioritizationFees =
          await connection.getRecentPrioritizationFees();
        if (recentPrioritizationFees && recentPrioritizationFees.length > 0) {
          // Use median of recent prioritization fees + base fee
          const fees = recentPrioritizationFees
            .map((f) => f.prioritizationFee)
            .sort((a, b) => a - b);
          const medianFee = fees[Math.floor(fees.length / 2)];
          lamportsPerSignature = Math.max(5000, medianFee + 5000); // Base fee + median priority fee
        }
      } catch (feeError) {
        console.warn(
          "Failed to get prioritization fees, using default:",
          feeError.message
        );
      }

      const response = {
        jsonrpc: "2.0",
        result: {
          context: {
            slot,
          },
          value: {
            blockhash,
            feeCalculator: {
              lamportsPerSignature,
            },
            // Include additional useful information
            lastValidBlockHeight,
          },
        },
        id,
      };

      // Log response time
      if (process.env.NODE_ENV !== "production") {
        console.log(
          `[${new Date().toISOString()}] ${method} completed in ${
            Date.now() - startTime
          }ms`
        );
      }

      return res.json(response);
    } catch (err) {
      console.error(`Error handling ${method}:`, err);
      return res.status(500).json({
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: `Internal error: ${err.message}`,
        },
        id,
      });
    }
  }

  // Forward all other methods to Helius RPC
  try {
    const requestBody = {
      jsonrpc,
      method,
      id,
      ...(params && { params }),
    };

    const solanaResponse = await fetch(HELIUS_RPC_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "SolanaProxy/1.0",
      },
      body: JSON.stringify(requestBody),
    });

    if (!solanaResponse.ok) {
      throw new Error(
        `HTTP ${solanaResponse.status}: ${solanaResponse.statusText}`
      );
    }

    const data = await solanaResponse.json();

    // Log response time for proxied requests
    if (process.env.NODE_ENV !== "production") {
      console.log(
        `[${new Date().toISOString()}] ${method} proxied in ${
          Date.now() - startTime
        }ms`
      );
    }

    return res.json(data);
  } catch (error) {
    console.error(`Error proxying ${method}:`, error);
    return res.status(500).json({
      jsonrpc: "2.0",
      error: {
        code: -32603,
        message: `Proxy error: ${error.message}`,
      },
      id,
    });
  }
});

// Health check endpoint
app.get("/health", async (req, res) => {
  try {
    const slot = await connection.getSlot();
    res.json({
      status: "healthy",
      timestamp: new Date().toISOString(),
      solana_slot: slot,
      rpc_endpoint: HELIUS_RPC_URL.replace(/api-key=[^&]+/, "api-key=***"),
    });
  } catch (error) {
    res.status(503).json({
      status: "unhealthy",
      error: error.message,
      timestamp: new Date().toISOString(),
    });
  }
});

// Graceful shutdown
const server = app.listen(port, () => {
  console.log(`🚀 Solana RPC proxy running at http://localhost:${port}`);
  console.log(
    `📡 Using RPC endpoint: ${HELIUS_RPC_URL.replace(
      /api-key=[^&]+/,
      "api-key=***"
    )}`
  );
  console.log(`🏥 Health check available at http://localhost:${port}/health`);
});

process.on("SIGTERM", () => {
  console.log("SIGTERM received, shutting down gracefully...");
  server.close(() => {
    console.log("Server closed");
    process.exit(0);
  });
});

process.on("SIGINT", () => {
  console.log("SIGINT received, shutting down gracefully...");
  server.close(() => {
    console.log("Server closed");
    process.exit(0);
  });
});
