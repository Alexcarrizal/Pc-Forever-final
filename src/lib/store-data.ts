export type Product = {
  slug: string;
  name: string;
  brand: string;
  category: string;
  sku: string;
  price: number;
  oldPrice?: number;
  stock: number;
  rating: number;
  specs: { label: string; value: string }[];
  description: string;
  badge?: "Oferta" | "Nuevo" | "Más vendido";
  processor?: string;
  ram?: string;
  storage?: string;
};

export const CATEGORIES = [
  { slug: "computadoras", name: "Computadoras", desc: "Equipos de escritorio" },
  { slug: "laptops", name: "Laptops", desc: "Portátiles y ultrabooks" },
  { slug: "mini-pc", name: "Mini PC", desc: "Formato compacto" },
  { slug: "monitores", name: "Monitores", desc: "Alta tasa de refresco" },
  { slug: "gaming", name: "Gaming", desc: "Setups de alto FPS" },
  { slug: "componentes", name: "Componentes", desc: "CPU, GPU, RAM, SSD" },
  { slug: "impresoras", name: "Impresoras", desc: "Láser y tinta continua" },
  { slug: "redes", name: "Redes", desc: "Routers y switches" },
  { slug: "accesorios", name: "Accesorios", desc: "Periféricos premium" },
  { slug: "software", name: "Software", desc: "Licencias originales" },
  { slug: "streaming", name: "Streaming", desc: "Audio, video y captura" },
  { slug: "servicios", name: "Servicios técnicos", desc: "Soporte certificado" },
] as const;

export const BRANDS = [
  "HP",
  "Dell",
  "Lenovo",
  "ASUS",
  "MSI",
  "Kingston",
  "ADATA",
  "AMD",
  "Intel",
  "Gigabyte",
  "Corsair",
  "Yeyian",
];

export const PRODUCTS: Product[] = [];

export const SERVICES = [
  {
    slug: "mantenimiento-preventivo",
    name: "Mantenimiento preventivo",
    desc: "Limpieza profunda, cambio de pasta térmica y optimización de flujo de aire.",
    price: "Desde $499",
  },
  {
    slug: "mantenimiento-correctivo",
    name: "Mantenimiento correctivo",
    desc: "Diagnóstico a nivel componente y reparación con refacciones originales.",
    price: "Desde $650",
  },
  {
    slug: "cambio-ssd",
    name: "Cambio de SSD",
    desc: "Migración de sistema sin perder tus datos, con clonado 1:1.",
    price: "Desde $350",
  },
  {
    slug: "cambio-ram",
    name: "Cambio o ampliación de RAM",
    desc: "Validación de compatibilidad y pruebas de estabilidad incluidas.",
    price: "Desde $250",
  },
  {
    slug: "instalacion-windows",
    name: "Instalación de Windows",
    desc: "Licencia original, drivers actualizados y suite base configurada.",
    price: "Desde $450",
  },
  {
    slug: "respaldo-informacion",
    name: "Respaldo de información",
    desc: "Copia segura y verificada de tus archivos antes de cualquier intervención.",
    price: "Desde $400",
  },
  {
    slug: "recuperacion-datos",
    name: "Recuperación de datos",
    desc: "Rescate de unidades dañadas en sala limpia. Diagnóstico sin costo.",
    price: "Cotización",
  },
  {
    slug: "armado-pc-gamer",
    name: "Armado de PC Gamer",
    desc: "Selección de piezas, ensamble profesional y 24 h de pruebas de estrés.",
    price: "Desde $1,200",
  },
  {
    slug: "cotizacion-personalizada",
    name: "Cotización personalizada",
    desc: "Proyectos para empresa, escuelas y estudios de contenido.",
    price: "Sin costo",
  },
];

export const REVIEWS = [
  {
    name: "Mariana Robles",
    role: "Estudio de diseño, CDMX",
    text: "Compre una Computadora de oficina y estoy muy contenta, me funciona muy bien en mis tareas de diseño.",
    rating: 5,
  },
  {
    name: "Carlos Elizondo",
    role: "Estudiante",
    text: "Me recuperaron el disco donde tenía todo el material grabado. Pensé que lo había perdido. Servicio honesto y rápido.",
    rating: 5,
  },
  {
    name: "Ana Sofía Vega",
    role: "Contadora",
    text: "Compre una laptop a meses sin intereses y me la mandaron por paqueteria, llego en buen estado todo bien sin ningun problema.",
    rating: 5,
  },
];

export const FAQS = [
  {
    q: "¿Realizan envíos a toda la República Mexicana?",
    a: "Si. Enviamos nuestros productos por paqueteria, el tiempo estimado es de 2  a 5 días hábiles, en algunos productos tenemos envios gratis.",
  },
  {
    q: "¿Qué métodos de pago aceptan?",
    a: "Efectivo, transferencia bancaria (SPEI) y pago a convenir por WhatsApp.",
  },
  {
    q: "¿Cómo funciona la garantía?",
    a: "La garantía depende de las condiciones del distribuidor. Si se requiere un cambio o reparación, el proceso se resuelve en un plazo de 15 a 30 días hábiles. Las condiciones aplicables se indican en la nota de remisión.",
  },
  {
    q: "¿Tienen local establecido?",
    a: "Contamos con local establecido, no arriesges tu dinero ven y vistanos aqui te podemos asesorar personalmente para la compra de tu equipo de computo o si requieres algun componente, accesorio o algun servicio a tu equipo.",
  },
];


export const WHATSAPP_URL = "https://wa.me/525620053397";

export const formatMXN = (value: number) => {
  const finite = Number.isFinite(value) ? value : 0;
  const safe = Math.abs(finite) < 0.5 ? 0 : finite;
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    maximumFractionDigits: 0,
  }).format(safe);
};

export const monthlyPayment = (price: number, months = 12) => price / months;

export const getProduct = (slug: string) => PRODUCTS.find((p) => p.slug === slug);
