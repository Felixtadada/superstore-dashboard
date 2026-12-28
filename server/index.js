const path = require("path");
const express = require("express");
const cors = require("cors");
const mysql = require("mysql2/promise");
require("dotenv").config();

const app = express();
app.use(cors());
app.use(express.json());

const publicDir = path.join(__dirname, "../public");
app.use(express.static(publicDir));

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
});

app.get("/api/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/summary", async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT
        COUNT(DISTINCT o.Order_ID) AS total_orders,
        COALESCE(SUM(oi.Sales), 0) AS total_sales,
        COALESCE(SUM(oi.Quantities), 0) AS total_quantities,
        COALESCE(SUM(oi.Profits), 0) AS total_profits
      FROM order_item oi
      LEFT JOIN orders o ON oi.Order_ID = o.Order_ID
    `);
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Keep API routes above this so they aren't shadowed
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "main.html"));
});

const PORT = Number(process.env.PORT || 8080);
app.listen(PORT, () => {
  console.log(`Server listening on ${PORT}`);
});
app.use(express.static(__dirname));

app.get(["/", "/main.html"], (req, res) => {
  res.sendFile(path.join(__dirname, "main.html"));
});
