import Link from "next/link";
import { ProductArt } from "@/components/ProductArt";
import { PRODUCTS } from "@/lib/catalog";

export default function ShopPage() {
  return (
    <main className="shell" id="main">
      <section className="hero" aria-labelledby="hero-title">
        <div>
          <p className="eyebrow">Reversa · Demo store</p>
          <h1 id="hero-title">Pay online. Refunds that can only come back to you.</h1>
        </div>
        <p className="lede">
          Your payment is held for a short window before the shop receives it. If something is wrong, a refund goes back to the wallet that paid,
          and nowhere else.
        </p>
        <div className="hero-badges">
          <span className="pill">
            <span className="dot" aria-hidden="true" /> Gasless checkout
          </span>
          <span className="pill">Paid in tUSD8</span>
          <span className="pill">QDay Aevum testnet</span>
        </div>
      </section>

      <section aria-labelledby="shop-title" className="stack-sm">
        <h2 id="shop-title">Shop</h2>
        <div className="products">
          {PRODUCTS.map((p) => (
            <Link key={p.sku} href={`/checkout/${p.sku}`} className="product" aria-label={`${p.name}, ${p.price} tUSD8`}>
              <div className="product-art">
                <ProductArt sku={p.sku} />
              </div>
              <div className="product-body">
                <span className="product-name">{p.name}</span>
                <span className="product-blurb">{p.blurb}</span>
                <div className="product-foot">
                  <span className="price num">
                    {p.price} <small>tUSD8</small>
                  </span>
                  <span className="product-cta" aria-hidden="true">
                    Buy now →
                  </span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      </section>

      <section aria-labelledby="how-title" className="stack-sm">
        <h2 id="how-title">How protected refunds work</h2>
        <div className="card">
          <div className="how">
            <div className="how-item">
              <span className="how-num">1</span>
              <h3>You pay</h3>
              <p>Sign once in your wallet. You do not need gas. The payment goes to a smart contract, not straight to the shop.</p>
            </div>
            <div className="how-item">
              <span className="how-num">2</span>
              <h3>It is held</h3>
              <p>For a short window the money waits in the contract. The shop, or its limited refund assistant, can send it back to you.</p>
            </div>
            <div className="how-item">
              <span className="how-num">3</span>
              <h3>It is released</h3>
              <p>If no refund is made, anyone can release the payment to the shop when the window ends. Your receipt shows every step.</p>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
