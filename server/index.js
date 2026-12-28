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

app.get("/api/queries", async (req, res) => {
  const {
    type = "customer-orders",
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
          JOIN Orders o ON o.customer_ID = c.customer_ID
          LEFT JOIN Order_item oi ON oi.Order_ID = o.Order_ID
          WHERE (? = '' OR c.customer_name LIKE ? OR c.segment LIKE ?)
            AND (? = '' OR o.Order_Date >= ?)
            AND (? = '' OR o.Order_Date <= DATE_ADD(?, INTERVAL 1 DAY))
            AND (? = '' OR EXISTS (
              SELECT 1 FROM Order_item oi2
              JOIN Product p2 ON p2.Product_ID = oi2.Product_ID
              WHERE oi2.Order_ID = o.Order_ID AND p2.category = ?
            ))
          GROUP BY c.customer_ID, c.customer_name, c.segment
          ORDER BY total_sales DESC
          LIMIT ?
          `,
          [search, like, like, startDate, startDate, endDate, endDate, category, category, safeLimit]
        );
        return res.json(rows);
      }

      case "top-products": {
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
              AND (? = '' OR p.category = ?)
            GROUP BY p.Product_ID, p.Product_name, p.category, p.sub_category
          )
          SELECT * FROM ranked_products
          ORDER BY sales_rank, total_sales DESC
          LIMIT ?
          `,
          [search, like, like, like, category, category, safeLimit]
        );
        return res.json(rows);
      }

      case "order-details": {
        const [rows] = await pool.query(
          `
          SELECT
            o.Order_ID,
            DATE_FORMAT(o.Order_Date, '%Y-%m-%d') AS Order_Date,
            o.Ship_Mode,
            c.customer_name,
            l.City,
            l.State,
            l.Region,
            p.category,
            p.sub_category,
            oi.Quantities,
            ROUND(oi.Sales, 2) AS Sales,
            ROUND(oi.Profits, 2) AS Profits
          FROM Order_item oi
          JOIN Orders o ON o.Order_ID = oi.Order_ID
          JOIN customer c ON c.customer_ID = o.customer_ID
          JOIN Product p ON p.Product_ID = oi.Product_ID
          LEFT JOIN Location l ON l.Location_ID = o.Location_ID
          WHERE (? = '' OR o.Order_ID LIKE ? OR c.customer_name LIKE ? OR l.City LIKE ? OR l.Region LIKE ?)
            AND (? = '' OR p.category = ?)
          ORDER BY o.Order_Date DESC, oi.Row_ID
          LIMIT ?
          `,
          [search, like, like, like, like, category, category, safeLimit]
        );
        return res.json(rows);
      }

      case "category-sales": {
        const [rows] = await pool.query(
          `
          SELECT
            p.category,
            COUNT(DISTINCT o.Order_ID) AS order_count,
            COUNT(*) AS line_items,
            SUM(oi.Quantities) AS total_units,
            ROUND(SUM(oi.Sales), 2) AS total_sales,
            ROUND(SUM(oi.Profits), 2) AS total_profit,
            ROUND(SUM(oi.Profits) / NULLIF(SUM(oi.Sales), 0) * 100, 2) AS margin_pct
          FROM Order_item oi
          JOIN Product p ON p.Product_ID = oi.Product_ID
          JOIN Orders o ON o.Order_ID = oi.Order_ID
          WHERE (? = '' OR p.category = ?)
          GROUP BY p.category
          ORDER BY total_sales DESC
          `,
          [category, category]
        );
        return res.json(rows);
      }

      case "high-value-customers": {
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
          LIMIT ?
          `,
          [search, like, like, safeLimit]
        );
        return res.json(rows);
      }

      case "category-view": {
        const [rows] = await pool.query(
          `
          SELECT *
          FROM v_category_summary
          WHERE (? = '' OR category = ?)
          ORDER BY total_sales DESC
          `,
          [category, category]
        );
        return res.json(rows);
      }

      case "order-lookup": {
        const [resultSets] = await pool.query("CALL sp_get_order_details(?)", [search]);
        const rows = Array.isArray(resultSets[0]) ? resultSets[0] : [];
        return res.json(rows);
      }

      case "filtered-orders": {
        const disc = Math.min(Math.max(Number(minDiscount) || 0.2, 0), 1);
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
            AND (? = '' OR o.Order_ID LIKE ? OR c.customer_name LIKE ?)
          ORDER BY oi.Profits ASC, oi.Sales DESC
          LIMIT ?
          `,
          [disc, category, category, search, like, like, safeLimit]
        );
        return res.json(rows);
      }

      default:
        return res.status(400).json({ error: "Unknown query type." });
    }
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
