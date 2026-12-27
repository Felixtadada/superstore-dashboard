import os
from pathlib import Path
import mysql.connector
import pandas as pd
from dotenv import load_dotenv

load_dotenv()

CLEAN_DIR = Path("cleaned_superstore")


def get_connection():
    password = os.getenv("DB_PASSWORD")
    if not password:
        raise ValueError("DB_PASSWORD is not set in .env")
    return mysql.connector.connect(
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=int(os.getenv("DB_PORT", "3306")),
        user=os.getenv("DB_USER", "root"),
        password=password,
        database=os.getenv("DB_NAME", "superstore"),
    )


def rows_from_csv(filename: str, columns: list[str], date_cols: list[str] | None = None):
    df = pd.read_csv(CLEAN_DIR / filename, dtype=str, keep_default_na=False)
    df = df[columns].copy()
    for col in columns:
        df[col] = df[col].replace({"": None, "nan": None, "NaN": None, "NaT": None})
    if date_cols:
        for col in date_cols:
            parsed = pd.to_datetime(df[col], errors="coerce")
            df[col] = parsed.dt.strftime("%Y-%m-%d %H:%M:%S").where(parsed.notna(), None)
    return [tuple(r) for r in df.itertuples(index=False, name=None)]


def main():
    conn = get_connection()
    cursor = conn.cursor()
    try:
        loads = [
            (
                "customer.csv",
                ["customer_ID", "customer_name", "segment"],
                None,
                "INSERT IGNORE INTO customer (customer_ID, customer_name, segment) VALUES (%s, %s, %s)",
            ),
            (
                "Location.csv",
                ["Location_ID", "Postal_code", "City", "State", "Region", "country"],
                None,
                "INSERT IGNORE INTO Location (Location_ID, Postal_code, City, State, Region, country) VALUES (%s, %s, %s, %s, %s, %s)",
            ),
            (
                "Product.csv",
                ["Product_ID", "Product_name", "category", "sub_category"],
                None,
                "INSERT IGNORE INTO Product (Product_ID, Product_name, category, sub_category) VALUES (%s, %s, %s, %s)",
            ),
            (
                "Orders.csv",
                ["Order_ID", "Order_Date", "Ship_DATE", "Ship_Mode", "customer_ID", "Location_ID"],
                ["Order_Date", "Ship_DATE"],
                "INSERT IGNORE INTO Orders (Order_ID, Order_Date, Ship_DATE, Ship_Mode, customer_ID, Location_ID) VALUES (%s, %s, %s, %s, %s, %s)",
            ),
            (
                "Order_item.csv",
                ["Row_ID", "Order_ID", "Product_ID", "Sales", "Quantities", "Discount", "Profits"],
                None,
                "INSERT IGNORE INTO Order_item (Row_ID, Order_ID, Product_ID, Sales, Quantities, Discount, Profits) VALUES (%s, %s, %s, %s, %s, %s, %s)",
            ),
        ]

        for filename, cols, date_cols, sql in loads:
            data = rows_from_csv(filename, cols, date_cols)
            cursor.executemany(sql, data)
            print(f"{filename}: {cursor.rowcount} rows affected")

        conn.commit()
        print("Done.")
    finally:
        cursor.close()
        conn.close()


if __name__ == "__main__":
    main()
