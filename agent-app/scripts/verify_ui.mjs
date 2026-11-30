async function test() {
  const adminRes = await fetch("http://localhost:3000/admin");
  const adminHtml = await adminRes.text();
  console.log("Admin Status:", adminRes.status);
  console.log("Has demo card:", adminHtml.includes('id="demo-credentials-card"'));
  console.log("Has admin email:", adminHtml.includes("admin@opspulse.dev"));
  console.log("Has admin pass:", adminHtml.includes("OpsPulseAdmin2026!"));
  console.log("Has btn-copy:", adminHtml.includes("btn-copy"));

  const indexRes = await fetch("http://localhost:3000/");
  const indexHtml = await indexRes.text();
  console.log("Index Status:", indexRes.status);
  console.log("Has KPI strip:", indexHtml.includes("kpi-strip"));
  console.log("Has Admin link:", indexHtml.includes("/admin"));

  const cssRes = await fetch("http://localhost:3000/admin.css");
  const cssText = await cssRes.text();
  console.log("admin.css Status:", cssRes.status);
  console.log("Has .demo-card in css:", cssText.includes(".demo-card"));
  console.log("Has .live-dot in css:", cssText.includes(".live-dot"));
}

test().catch(console.error);
