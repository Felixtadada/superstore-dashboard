const path = require("path");
const express = require("express");
const mysql = require("mysql2/promise");

const app = express();
const PORT = process.env.PORT || 3000;

const pool = mysql.createPool({
  host: process.env.MYSQLHOST || process.env.DB_HOST || "127.0.0.1",
  port: Number(process.env.MYSQLPORT || process.env.DB_PORT || 3306),
  user: process.env.MYSQLUSER || process.env.DB_USER || "root",
  password: process.env.MYSQLPASSWORD || process.env.DB_PASSWORD || "",
  database: process.env.MYSQLDATABASE || process.env.DB_NAME || "superstore",
  waitForConnections: true,
  connectionLimit: 10,
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "main.html"));
});

app.get("/api/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/summary", async (_req, res) => {
  try {
    const [[rows]] = await pool.query(`
      SELECT
        COUNT(DISTINCT o.Order_ID) AS total_orders,
        COALESCE(SUM(oi.Sales), 0) AS total_sales,
        COALESCE(SUM(oi.Quantities), 0) AS total_quantities,
        COALESCE(SUM(oi.Profits), 0) AS total_profits
      FROM Orders o
      LEFT JOIN Order_item oi ON oi.Order_ID = o.Order_ID
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 1. Top-selling products (CTE + DENSE_RANK)
app.get("/api/task4/top-products", async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 50);
    const search = (req.query.q || "").trim();

    const [rows] = await pool.query(
      `
      WITH ranked_products AS (
        SELECT
          DENSE_RANK() OVER (ORDER BY SUM(oi.Sales) DESC) AS sales_rank,
          p.Product_ID,
          p.Product_name,
          p.category,
          p.sub_category,
          SUM(oi.Quantities) AS units_sold,
          ROUND(SUM(oi.Sales), 2) AS total_sales,
          ROUND(SUM(oi.Profits), 2) AS total_profit
        FROM Product p
        JOIN Order_item oi ON oi.Product_ID = p.Product_ID
        WHERE (? = '' OR p.Product_name LIKE ? OR p.sub_category LIKE ? OR p.category LIKE ?)
        GROUP BY p.Product_ID, p.Product_name, p.category, p.sub_category
      )
      SELECT *
      FROM ranked_products
      WHERE sales_rank <= ?
      ORDER BY sales_rank, total_sales DESC
      `,
      [search, `%${search}%`, `%${search}%`, `%${search}%`, limit]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Multi-table order search (Order_ID, customer, or region)
app.get("/api/task4/orders", async (req, res) => {
  try {
    const q = (req.query.q || "").trim();
    const [rows] = await pool.query(
      `
      SELECT
        o.Order_ID,
        DATE_FORMAT(o.Order_Date, '%Y-%m-%d') AS Order_Date,
        o.Ship_Mode,
        c.customer_name,
        c.segment,
        l.City,
        l.State,
        l.Region,
        p.category,
        p.sub_category,
        oi.Quantities,
        ROUND(oi.Sales, 2) AS Sales,
        ROUND(oi.Discount * 100, 1) AS Discount_pct,
        ROUND(oi.Profits, 2) AS Profits
      FROM Order_item oi
      JOIN Orders o ON o.Order_ID = oi.Order_ID
      JOIN customer c ON c.customer_ID = o.customer_ID
      JOIN Product p ON p.Product_ID = oi.Product_ID
      LEFT JOIN Location l ON l.Location_ID = o.Location_ID
      WHERE (? = '' OR o.Order_ID LIKE ? OR c.customer_name LIKE ? OR l.Region LIKE ?)
      ORDER BY o.Order_Date DESC, o.Order_ID, oi.Row_ID
      LIMIT 100
      `,
      [q, `%${q}%`, `%${q}%`, `%${q}%`]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Category aggregate analysis
app.get("/api/task4/categories", async (_req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT
        p.category,
        COUNT(DISTINCT o.Order_ID) AS order_count,
        COUNT(*) AS line_item_count,
        SUM(oi.Quantities) AS total_units,
        ROUND(SUM(oi.Sales), 2) AS total_sales,
        ROUND(SUM(oi.Profits), 2) AS total_profit,
        ROUND(AVG(oi.Discount) * 100, 2) AS avg_discount_pct,
        ROUND(SUM(oi.Profits) / NULLIF(SUM(oi.Sales), 0) * 100, 2) AS profit_margin_pct
      FROM Order_item oi
      JOIN Product p ON p.Product_ID = oi.Product_ID
      JOIN Orders o ON o.Order_ID = oi.Order_ID
      GROUP BY p.category
      ORDER BY total_sales DESC
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. High-value customers subquery
app.get("/api/task4/high-value-customers", async (req, res) => {
  try {
    const q = (req.query.q || "").trim();
    const [rows] = await pool.query(
      `
      SELECT
        c.customer_ID,
        c.customer_name,
        c.segment,
        t.order_count,
        ROUND(t.total_sales, 2) AS total_sales,
        ROUND(t.total_profit, 2) AS total_profit
      FROM customer c
      JOIN (
        SELECT
          o.customer_ID,
          COUNT(DISTINCT o.Order_ID) AS order_count,
          SUM(oi.Sales) AS total_sales,
          SUM(oi.Profits) AS total_profit
        FROM Orders o
        JOIN Order_item oi ON oi.Order_ID = o.Order_ID
        GROUP BY o.customer_ID
      ) t ON t.customer_ID = c.customer_ID
      WHERE t.total_sales > (
        SELECT AVG(customer_total)
        FROM (
          SELECT SUM(oi2.Sales) AS customer_total
          FROM Orders o2
          JOIN Order_item oi2 ON oi2.Order_ID = o2.Order_ID
          GROUP BY o2.customer_ID
        ) avg_sub
      )
      AND (? = '' OR c.customer_name LIKE ? OR c.segment LIKE ?)
      ORDER BY t.total_sales DESC
      LIMIT 100
      `,
      [q, `%${q}%`, `%${q}%`]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Filtered loss-making orders
app.get("/api/task4/losses", async (req, res) => {
  try {
    const category = (req.query.category || "").trim();
    const minDiscount = Math.min(Math.max(Number(req.query.minDiscount) || 0.2, 0), 1);

    const [rows] = await pool.query(
      `
      SELECT
        o.Order_ID,
        DATE_FORMAT(o.Order_Date, '%Y-%m-%d') AS Order_Date,
        c.customer_name,
        p.category,
        p.sub_category,
        oi.Quantities,
        ROUND(oi.Sales, 2) AS Sales,
        ROUND(oi.Discount * 100, 1) AS Discount_pct,
        ROUND(oi.Profits, 2) AS Profits
      FROM Order_item oi
      JOIN Orders o ON o.Order_ID = oi.Order_ID
      JOIN customer c ON c.customer_ID = o.customer_ID
      JOIN Product p ON p.Product_ID = oi.Product_ID
      WHERE oi.Profits < 0
        AND oi.Discount >= ?
        AND (? = '' OR p.category = ?)
      ORDER BY oi.Profits ASC, oi.Sales DESC
      LIMIT 100
      `,
      [minDiscount, category, category]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
