import os
from pathlib import Path
import pandas as pd



def read_superstore_csv(csv_path: str) -> pd.DataFrame:
    for encoding in ("utf-8-sig", "cp1252", "latin1"):
        try:
            return pd.read_csv(csv_path, encoding=encoding)
        except UnicodeDecodeError:
            continue
    return pd.read_csv(csv_path, encoding="latin1", errors="replace")


def clean_superstore(csv_path: str, output_dir: str = "cleaned_superstore") -> dict[str, pd.DataFrame]:
    df = read_superstore_csv(csv_path)

    # 1. Normalize headers & trim string values
    df.columns = [col.strip() for col in df.columns]
    obj_cols = df.select_dtypes(include=["object", "string"]).columns
    for col in obj_cols:
        df[col] = df[col].astype(str).str.strip()
        df.loc[df[col].isin(["", "nan", "None"]), col] = pd.NA

    # 2. Parse dates & numeric fields
    df["Order_Date"] = pd.to_datetime(df["Order Date"], errors="coerce")
    df["Ship_DATE"] = pd.to_datetime(df["Ship Date"], errors="coerce")

    for num_col in ["Row ID", "Sales", "Quantity", "Discount", "Profit"]:
        df[num_col] = pd.to_numeric(df[num_col], errors="coerce")

    # 3. Drop rows missing core keys or violating integrity rules (keep negative Profit)
    valid_mask = (
        df["Row ID"].notna()
        & df["Order ID"].notna()
        & df["Customer ID"].notna()
        & df["Product ID"].notna()
        & (df["Sales"] >= 0)
        & (df["Quantity"] > 0)
        & (df["Discount"].between(0.0, 1.0, inclusive="both"))
        & (
            df["Order_Date"].isna()
            | df["Ship_DATE"].isna()
            | (df["Ship_DATE"] >= df["Order_Date"])
        )
    )
    df = df[valid_mask].drop_duplicates(subset=["Row ID"]).copy()
    df["Row ID"] = df["Row ID"].astype("int64")
    df["Quantity"] = df["Quantity"].astype("int64")

    # 4. Build normalized tables matching Task 1 ER diagram casing
    customer = (
        df[["Customer ID", "Customer Name", "Segment"]]
        .drop_duplicates(subset=["Customer ID"])
        .rename(
            columns={
                "Customer ID": "customer_ID",
                "Customer Name": "customer_name",
                "Segment": "segment",
            }
        )
    )

    loc_src = ["Postal Code", "City", "State", "Region", "Country"]
    location = df[loc_src].drop_duplicates().copy().reset_index(drop=True)
    location.insert(0, "Location_ID", [f"LOC-{i + 1}" for i in range(len(location))])
    location = location.rename(
        columns={
            "Postal Code": "Postal_code",
            "City": "City",
            "State": "State",
            "Region": "Region",
            "Country": "country",
        }
    )

    product = (
        df[["Product ID", "Product Name", "Category", "Sub-Category"]]
        .drop_duplicates(subset=["Product ID"])
        .rename(
            columns={
                "Product ID": "Product_ID",
                "Product Name": "Product_name",
                "Category": "category",
                "Sub-Category": "sub_category",
            }
        )
    )

    merged = df.merge(
        location,
        left_on=loc_src,
        right_on=["Postal_code", "City", "State", "Region", "country"],
        how="left",
    )

    orders = (
        merged[
            ["Order ID", "Order_Date", "Ship_DATE", "Ship Mode", "Customer ID", "Location_ID"]
        ]
        .drop_duplicates(subset=["Order ID"])
        .rename(
            columns={
                "Order ID": "Order_ID",
                "Ship Mode": "Ship_Mode",
                "Customer ID": "customer_ID",
            }
        )
    )

    order_item = merged[
        ["Row ID", "Order ID", "Product ID", "Sales", "Quantity", "Discount", "Profit"]
    ].rename(
        columns={
            "Row ID": "Row_ID",
            "Order ID": "Order_ID",
            "Product ID": "Product_ID",
            "Sales": "Sales",
            "Quantity": "Quantities",
            "Discount": "Discount",
            "Profit": "Profits",
        }
    )

    tables = {
        "customer": customer,
        "Location": location,
        "Product": product,
        "Orders": orders,
        "Order_item": order_item,
    }

    out_path = Path(output_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    for name, table_df in tables.items():
        table_df.to_csv(out_path / f"{name}.csv", index=False)

    return tables


if __name__ == "__main__":
    csv_file = os.getenv("CSV_PATH", "superstore.csv")
    cleaned = clean_superstore(csv_file)
    for name, data in cleaned.items():
        print(f"{name}: {len(data)} rows")