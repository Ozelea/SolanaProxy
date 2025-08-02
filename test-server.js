// Simple test to verify the server starts
const express = require("express");
const app = express();
const port = 3001;

app.get("/", (req, res) => {
  res.json({ message: "Server is working!" });
});

const server = app.listen(port, () => {
  console.log(`Test server running at http://localhost:${port}`);
  console.log("Server started successfully!");

  // Auto-shutdown after 2 seconds for testing
  setTimeout(() => {
    console.log("Shutting down test server...");
    server.close(() => {
      console.log("Test completed successfully");
      process.exit(0);
    });
  }, 2000);
});
