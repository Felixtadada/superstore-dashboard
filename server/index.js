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

function buildSearchFilter(searchBy, search, like, cols) {
  if (!search) return { sql: "1=1", params: [] };
  if (searchBy === "customer_id" && cols.customerId) {
    return { sql: `${cols.customerId} LIKE ?`, params: [like] };
  }
  if (searchBy === "order_id" && cols.orderId) {
    return { sql: `${cols.orderId} LIKE ?`, params: [like] };
  }
  if (searchBy === "category" && cols.category) {
    return { sql: `${cols.category} LIKE ?`, params: [like] };
  }
  const fallback = cols.fallback || [];
  if (!fallback.length) return { sql: "1=1", params: [] };
  return {
    sql: `(${fallback.map((col) => `${col} LIKE ?`).join(" OR ")})`,
    params: fallback.map(() => like),
  };
}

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
      FROM orders o
      LEFT JOIN order_item oi ON oi.Order_ID = o.Order_ID
    `);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/options", async (req, res) => {
  const { searchBy = "all", type = "customer-orders", q = "" } = req.query;
  const search = String(q).trim();
  const like = `%${search}%`;
  const mode = searchBy === "all" && type === "order-lookup" ? "order_id" : searchBy;

  try {
    if (mode === "customer_id") {
      const [rows] = await pool.query(
        `
        SELECT DISTINCT
          customer_ID AS value,
          CONCAT(customer_ID, ' — ', customer_name) AS label
        FROM customer
        WHERE (? = '' OR customer_ID LIKE ? OR customer_name LIKE ?)
        ORDER BY customer_ID ASC
        LIMIT 200
        `,
        [search, like, like]
      );
      return res.json(rows);
    }

    if (mode === "order_id") {
      const [rows] = await pool.query(
        `
        SELECT DISTINCT
          Order_ID AS value,
          Order_ID AS label
        FROM orders
        WHERE (? = '' OR Order_ID LIKE ?)
        ORDER BY Order_ID DESC
        LIMIT 200
        `,
        [search, like]
      );
      return res.json(rows);
    }

    if (mode === "category") {
      const [rows] = await pool.query(
        `
        SELECT DISTINCT
          category AS value,
          category AS label
        FROM product
        WHERE category IS NOT NULL
          AND category <> ''
          AND (? = '' OR category LIKE ?)
        ORDER BY category ASC
        `,
        [search, like]
      );
      return res.json(rows);
    }

    const [rows] = await pool.query(
      `
      SELECT * FROM (
        SELECT DISTINCT
          customer_ID AS value,
          CONCAT('Customer: ', customer_ID, ' (', customer_name, ')') AS label
        FROM customer
        WHERE (? = '' OR customer_ID LIKE ? OR customer_name LIKE ?)
        LIMIT 100
      ) c
      UNION ALL
      SELECT * FROM (
        SELECT DISTINCT
          Order_ID AS value,
          CONCAT('Order: ', Order_ID) AS label
        FROM orders
        WHERE (? = '' OR Order_ID LIKE ?)
        LIMIT 100
      ) o
      `,
      [search, like, like, search, like]
    );
    return res.json(rows);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.get("/api/queries", async (req, res) => {
  const {
    type = "customer-orders",
    searchBy = "all",
    q = "",
    startDate = "",
    endDate = "",
    category = "",
    minDiscount = "0.2",
    limit = "50",
  } = req.query;

  const search = String(q).trim();
  const like = `%${search}%`;
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);

  try {
    switch (type) {
      case "customer-orders": {
        const filter = buildSearchFilter(searchBy, search, like, {
          customerId: "c.customer_ID",
          orderId: "o.Order_ID",
          category: "p2.category",
          fallback: ["c.customer_ID", "c.customer_name", "c.segment"],
        });

        const params = [
          ...filter.params,
          startDate,
          startDate,
          endDate,
          endDate,
          category,
          category,
          safeLimit,
        ];

        if (searchBy === "order_id" && search) {
          const [rows] = await pool.query(
            `
            SELECT
              c.customer_ID,
              c.customer_name,
              c.segment,
              COUNT(DISTINCT o.Order_ID) AS order_count,
              ROUND(COALESCE(SUM(oi.Sales), 0), 2) AS total_sales,
              ROUND(COALESCE(SUM(oi.Profits), 0), 2) AS total_profit
            FROM customer c
            JOIN orders o ON o.customer_ID = c.customer_ID
            LEFT JOIN order_item oi ON oi.Order_ID = o.Order_ID
            WHERE ${filter.sql}
              AND (? = '' OR o.Order_Date >= ?)
              AND (? = '' OR o.Order_Date <= DATE_ADD(?, INTERVAL 1 DAY))
              AND (? = '' OR EXISTS (
                SELECT 1 FROM order_item oi2
                JOIN product p2 ON p2.Product_ID = oi2.Product_ID
                WHERE oi2.Order_ID = o.Order_ID AND p2.category = ?
              ))
            GROUP BY c.customer_ID, c.customer_name, c.segment
            ORDER BY total_sales DESC
            LIMIT ?
            `,
            params
          );
          return res.json(rows);
        }

        const [rows] = await pool.query(
          `
          SELECT
            c.customer_ID,
            c.customer_name,
            c.segment,
            COUNT(DISTINCT o.Order_ID) AS order_count,
            ROUND(COALESCE(SUM(oi.Sales), 0), 2) AS total_sales,
            ROUND(COALESCE(SUM(oi.Profits), 0), 2) AS total_profit
          FROM customer c
          JOIN orders o ON o.customer_ID = c.customer_ID
          LEFT JOIN order_item oi ON oi.Order_ID = o.Order_ID
          WHERE ${filter.sql}
            AND (? = '' OR o.Order_Date >= ?)
            AND (? = '' OR o.Order_Date <= DATE_ADD(?, INTERVAL 1 DAY))
            AND (? = '' OR EXISTS (
              SELECT 1 FROM order_item oi2
              JOIN product p2 ON p2.Product_ID = oi2.Product_ID
              WHERE oi2.Order_ID = o.Order_ID AND p2.category = ?
            ))
          GROUP BY c.customer_ID, c.customer_name, c.segment
          ORDER BY total_sales DESC
          LIMIT ?
          `,
          params
        );
        return res.json(rows);
      }

      case "top-products": {
        const filter = buildSearchFilter(searchBy, search, like, {
          category: "p.category",
          fallback: ["p.Product_name", "p.sub_category", "p.category"],
        });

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
            FROM product p
            JOIN order_item oi ON oi.Product_ID = p.Product_ID
            WHERE ${filter.sql}
              AND (? = '' OR p.category = ?)
            GROUP BY p.Product_ID, p.Product_name, p.category, p.sub_category
          )
          SELECT * FROM ranked_products
          ORDER BY sales_rank, total_sales DESC
          LIMIT ?
          `,
          [...filter.params, category, category, safeLimit]
        );
        return res.json(rows);
      }

      case "order-details": {
        const filter = buildSearchFilter(searchBy, search, like, {
          customerId: "c.customer_ID",
          orderId: "o.Order_ID",
          category: "p.category",
          fallback: ["o.Order_ID", "c.customer_ID", "c.customer_name", "l.City", "l.Region"],
        });

        const [rows] = await pool.query(
          `
          SELECT
            o.Order_ID,
            DATE_FORMAT(o.Order_Date, '%Y
