export type BlogSection = {
  heading: string;
  paragraphs?: string[];
  bullets?: string[];
  table?: { headers: string[]; rows: string[][] };
};

export type BlogPost = {
  slug: string;
  title: string;
  excerpt: string;
  tag: string;
  date: string;
  readMinutes: number;
  intro: string;
  sections: BlogSection[];
  takeaway: string;
};

export const POSTS: BlogPost[] = [
  {
    slug: "mejor-gpu-2026",
    title: "¿Cuál tarjeta de video conviene en 2026?",
    excerpt: "Comparamos rendimiento real por peso invertido en 1080p, 1440p y 4K.",
    tag: "Comparativa",
    date: "2026-07-28",
    readMinutes: 7,
    intro:
      "La tarjeta de video es el componente que más define la experiencia de juego y el que más presupuesto consume. Antes de decidir, define tres cosas: la resolución de tu monitor, la tasa de refresco que quieres sostener y la fuente de poder que tienes hoy. Con eso, la elección se vuelve simple.",
    sections: [
      {
        heading: "Primero la resolución, después la marca",
        paragraphs: [
          "Comprar una GPU de gama alta para un monitor de 1080p a 60 Hz es tirar dinero: el procesador se convierte en el cuello de botella y no verás los cuadros extra. Al revés, una tarjeta de entrada en un monitor 4K te obligará a bajar calidad en casi todo.",
          "La regla práctica: la GPU debe alcanzar, con calidad alta, al menos los mismos FPS que hertz tiene tu pantalla. Si tu monitor es de 144 Hz, apunta a 120–144 FPS estables en los juegos que realmente juegas.",
        ],
        bullets: [
          "1080p a 144 Hz: gama de entrada-media (8 GB de VRAM son suficientes hoy).",
          "1440p a 144–165 Hz: gama media-alta con 12 GB de VRAM como piso recomendable.",
          "4K a 60–120 Hz: gama alta con 16 GB de VRAM y CPU acorde.",
        ],
      },
      {
        heading: "La VRAM ya no es un detalle",
        paragraphs: [
          "Los títulos recientes con texturas de alta resolución y trazado de rayos consumen memoria de video con facilidad. Cuando la VRAM se satura, el juego no baja los FPS de forma pareja: aparecen tirones (stutter) que se sienten peor que un promedio bajo.",
          "Si piensas conservar el equipo tres o más años, prefiere 12 o 16 GB antes que unos cuantos FPS extra en la reseña del día del lanzamiento.",
        ],
      },
      {
        heading: "Escalado y generación de cuadros: úsalos con criterio",
        paragraphs: [
          "DLSS, FSR y XeSS reconstruyen la imagen a partir de una resolución interna menor y regalan rendimiento real con pérdida visual mínima en modo Calidad. La generación de cuadros es distinta: sube el número en pantalla pero no reduce la latencia, así que conviene en juegos de un jugador y no tanto en competitivos.",
        ],
      },
      {
        heading: "Comparativa rápida por presupuesto",
        table: {
          headers: ["Uso principal", "VRAM recomendada", "Fuente sugerida", "Qué priorizar"],
          rows: [
            ["Esports 1080p", "8 GB", "550 W 80 Plus", "Frecuencia de CPU y 144 Hz"],
            ["AAA 1440p", "12 GB", "650–750 W 80 Plus Gold", "Balance GPU/CPU y buen flujo de aire"],
            ["4K y creación", "16 GB+", "850 W 80 Plus Gold", "VRAM, disipación y SSD Gen4"],
            ["Edición y 3D", "16 GB+", "850 W 80 Plus Gold", "Núcleos CUDA/OpenCL y RAM 32 GB"],
          ],
        },
      },
      {
        heading: "Errores que vemos a diario en el taller",
        bullets: [
          "Instalar una GPU nueva con una fuente genérica sin certificación: es la causa número uno de reinicios bajo carga.",
          "Olvidar el espacio físico del gabinete: muchas tarjetas actuales superan los 30 cm de largo.",
          "No actualizar el BIOS de la tarjeta madre en equipos de generaciones anteriores.",
          "Dejar la GPU en una ranura PCIe secundaria con menos carriles disponibles.",
        ],
      },
    ],
    takeaway:
      "Elige la GPU en función del monitor que ya tienes, deja margen en VRAM y no escatimes en la fuente de poder. Si nos dices tu resolución y presupuesto, te armamos la configuración exacta.",
  },
  {
    slug: "ssd-vs-hdd",
    title: "SSD vs HDD: cuándo todavía vale la pena un disco mecánico",
    excerpt: "Velocidad, durabilidad y costo por terabyte explicados sin tecnicismos.",
    tag: "Guía",
    date: "2026-07-14",
    readMinutes: 6,
    intro:
      "Cambiar un disco duro mecánico por un SSD es, con diferencia, la mejora más notoria que puedes hacerle a una computadora con algunos años encima. Aun así, el HDD no está muerto: sigue siendo la forma más barata de guardar muchos terabytes.",
    sections: [
      {
        heading: "La diferencia que sí se siente",
        paragraphs: [
          "Un HDD depende de platos girando y un cabezal que se mueve físicamente. Un SSD no tiene partes móviles, por lo que responde en microsegundos. Eso se traduce en arranques de Windows en segundos, programas que abren de inmediato y un sistema que no se congela cuando varias tareas piden disco al mismo tiempo.",
        ],
        table: {
          headers: ["Aspecto", "HDD 7200 rpm", "SSD SATA", "SSD NVMe Gen4"],
          rows: [
            ["Lectura secuencial", "~150 MB/s", "~550 MB/s", "hasta 7000 MB/s"],
            ["Tiempo de acceso", "~10 ms", "~0.1 ms", "~0.05 ms"],
            ["Resistencia a golpes", "Baja", "Alta", "Alta"],
            ["Costo por TB", "El más bajo", "Medio", "Medio-alto"],
            ["Ruido y calor", "Audible", "Silencioso", "Silencioso, se calienta"],
          ],
        },
      },
      {
        heading: "Cuándo el HDD sigue teniendo sentido",
        bullets: [
          "Archivo de fotos, video y respaldos que consultas ocasionalmente.",
          "Grabación continua de cámaras de videovigilancia (discos específicos para esa tarea).",
          "Bibliotecas grandes de más de 4 TB donde el costo por terabyte manda.",
          "Como segunda unidad en un equipo que ya arranca desde SSD.",
        ],
        paragraphs: [
          "La configuración que más recomendamos en tienda: SSD NVMe para Windows y programas, más HDD de alta capacidad para el archivo pesado.",
        ],
      },
      {
        heading: "SATA o NVMe: cómo saber cuál acepta tu equipo",
        paragraphs: [
          "Las laptops y tarjetas madre de los últimos años traen una ranura M.2 que admite NVMe; los equipos anteriores solo aceptan SSD SATA de 2.5\". Si no estás seguro, revisa el modelo exacto o tráenos el equipo: la verificación es sin costo.",
          "En uso diario de oficina la diferencia entre SATA y NVMe es menor de lo que sugieren los números; donde sí se nota es al copiar archivos grandes, editar video o cargar juegos con streaming de texturas.",
        ],
      },
      {
        heading: "Durabilidad y respaldos",
        paragraphs: [
          "Los SSD modernos soportan cientos de terabytes escritos, muy por encima del uso doméstico normal. Aun así, ninguna unidad es eterna: un SSD suele fallar de forma repentina, mientras que un HDD casi siempre avisa con ruidos o sectores dañados.",
          "Sea cual sea tu unidad, mantén la regla 3-2-1: tres copias, en dos medios distintos, una fuera de casa u oficina.",
        ],
      },
    ],
    takeaway:
      "Si tu equipo aún arranca desde HDD, migrar a SSD es la mejor inversión por peso. En PC Forever hacemos el clonado 1:1 para que no pierdas nada de tu información.",
  },
  {
    slug: "mantenimiento-cada-cuando",
    title: "¿Cada cuándo dar mantenimiento a tu PC?",
    excerpt: "Señales de que tu equipo necesita limpieza antes de que sea tarde.",
    tag: "Tutorial",
    date: "2026-06-30",
    readMinutes: 5,
    intro:
      "El polvo es el enemigo silencioso de cualquier computadora: tapa los disipadores, sube las temperaturas y obliga al procesador a reducir su velocidad para protegerse. Un mantenimiento a tiempo cuesta mucho menos que una reparación.",
    sections: [
      {
        heading: "Frecuencia recomendada según el entorno",
        table: {
          headers: ["Entorno de uso", "Mantenimiento preventivo", "Cambio de pasta térmica"],
          rows: [
            ["Oficina o casa limpia", "Cada 12 meses", "Cada 2 años"],
            ["Con mascotas o alfombra", "Cada 6 meses", "Cada 12–18 meses"],
            ["Gaming intensivo o render", "Cada 6 meses", "Cada 12 meses"],
            ["Taller, obra o zona con polvo", "Cada 3–4 meses", "Cada 12 meses"],
          ],
        },
      },
      {
        heading: "Señales de que ya se pasó el tiempo",
        bullets: [
          "Los ventiladores suenan fuerte incluso en tareas ligeras.",
          "La laptop quema al tacto en la zona del teclado o la base.",
          "El equipo se apaga solo al jugar o al exportar video.",
          "Los FPS caen después de unos minutos de partida (throttling térmico).",
          "El sistema tarda en arrancar o se congela sin razón aparente.",
        ],
      },
      {
        heading: "Qué incluye un mantenimiento bien hecho",
        paragraphs: [
          "No es solo soplar aire comprimido. En nuestro taller el servicio preventivo contempla desarmado parcial, limpieza de disipadores y ventiladores, cambio de pasta térmica de calidad, revisión de conectores y cableado, y una prueba de estrés para confirmar temperaturas antes y después.",
        ],
        bullets: [
          "Limpieza física de polvo en disipadores, aspas y filtros.",
          "Cambio de pasta térmica en CPU y, si aplica, GPU.",
          "Revisión del estado del disco (SMART) y de la salud de la batería.",
          "Actualización de controladores y depuración de programas de inicio.",
          "Reporte por escrito con temperaturas medidas.",
        ],
      },
      {
        heading: "Lo que puedes hacer tú entre servicios",
        bullets: [
          "Mantener el equipo sobre superficies duras, nunca sobre cama o cojines.",
          "Dejar al menos 10 cm libres detrás del gabinete para la salida de aire.",
          "Revisar el espacio libre del disco: por debajo del 15% el sistema se vuelve lento.",
          "Evitar comer sobre el teclado y usar una funda si transportas la laptop a diario.",
        ],
      },
    ],
    takeaway:
      "Un preventivo al año en uso normal, o cada seis meses si juegas o hay mascotas en casa. El diagnóstico en PC Forever es sin costo: si algo no lo necesita, te lo decimos.",
  },
];

export const getPost = (slug: string) => POSTS.find((p) => p.slug === slug);

export const formatPostDate = (iso: string) =>
  new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long", year: "numeric" }).format(
    new Date(`${iso}T12:00:00`),
  );
