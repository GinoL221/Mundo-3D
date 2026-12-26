---
title: 'Manual de Identidad Visual'
subtitle: 'Mundo 3D'
date: 'Diciembre 2026'
---

## 1. Propósito y autoridad

Este manual define la identidad de **Mundo 3D** y es la fuente principal para decisiones de marca. Aplica a producto digital, comunicaciones, documentos y materiales derivados.

`DESIGN.md` traduce estas normas a criterios técnicos y registra su estado de implementación. No reemplaza este manual. El repositorio de producción determina qué está implementado, sin convertir una excepción técnica en una regla de marca.

Este documento no define componentes, breakpoints, arquitectura frontend ni tokens de implementación. Esos detalles corresponden a `DESIGN.md`.

Esta versión es **0.2**. Los cinco activos PNG de identidad —las cuatro variantes base y el isologotipo inverso— se conservan como fuente normativa aprobada, acompañados por tres derivaciones vectoriales SVG fieles (`Mundo3D_Isologotipo.svg`, `Mundo3D_Isologotipo_Inverso.svg` y `Mundo3D_Isotipo.svg`) aprobadas para renderizado web y favicon.

## 1.1. Personalidad

Mundo 3D es un taller que muestra piezas impresas. La marca debe transmitir:

- **Criterio:** la superficie se ve cuidada porque el trabajo por detrás también lo está.
- **Honestidad:** no se promete stock, pago ni encargos que el producto no tenga.
- **Oficio:** las figuras cargan el color; la interfaz se calla.
- **Claridad:** un evaluador entiende el catálogo en minutos.
- **Cercanía:** voz rioplatense de _vos_, directa, sin slogan de tienda genérica.

## 1.2. Nombre

Nombre de marca: **Mundo 3D**. En wordmark, `Mundo` en peso 400 y `3D` en peso 600. No usar `Mundo-3D` ni `MUNDO 3D` en piezas de marca, salvo identificadores técnicos de repositorio.

\newpage

## 2. Sistema de logotipos

Existen cuatro variantes principales y un activo inverso del isologotipo en PNG como fuente normativa (`docs/diseno/imagenes/`), junto con tres derivaciones vectoriales SVG fieles en `frontend/public/img/brand/` para web y favicon (`Mundo3D_Isologotipo.svg`, `Mundo3D_Isologotipo_Inverso.svg` y `Mundo3D_Isotipo.svg`). Deben usarse desde los activos indicados, sin reconstruirlas ni separar sus partes.

## 2.1. Variantes y contextos

### Isologotipo: icono y texto horizontal

Variante principal para encabezados, pies y comunicaciones con ancho suficiente.

![Isologotipo](imagenes/Mundo3D_Isologotipo.png)

### Logotipo: texto

Para espacios horizontales donde la marca ya está contextualizada y el icono no es necesario.

Usar el PNG aprobado. No reconstruir el wordmark con otra fuente ni separar partes del activo.

![Logotipo](imagenes/Mundo3D_Logotipo.png)

### Isotipo: icono

Tres capas apiladas, como una pieza impresa. Para favicon, avatar y espacios reducidos. Si el contexto no nombra a Mundo 3D, debe haber un nombre accesible o visible.

![Isotipo](imagenes/Mundo3D_Isotipo.png)

### Imagotipo: icono y texto apilado

Para composiciones verticales, presentaciones y piezas centradas.

![Imagotipo](imagenes/Mundo3D_Imagotipo.png)

## 2.2. Normas dimensionales

| Variante    |                                                      Digital |              Impreso |
| ----------- | -----------------------------------------------------------: | -------------------: |
| Isologotipo |                                        ancho mínimo `140 px` | ancho mínimo `35 mm` |
| Logotipo    |                                        ancho mínimo `120 px` | ancho mínimo `30 mm` |
| Isotipo     | sin mínimo de marca; usar el tamaño que preserve legibilidad |  ancho mínimo `8 mm` |
| Imagotipo   |                                         ancho mínimo `96 px` | ancho mínimo `24 mm` |

Estas medidas son los mínimos aprobados. Si el texto o la forma pierden definición, debe usarse un tamaño mayor. El área interactiva accesible se define por separado en §8.

## 2.3. Espacio de seguridad y fondos

La unidad **x** equivale a la altura de la letra mayúscula “M” del logotipo renderizado. Debe mantenerse al menos `1x` libre en los cuatro lados.

Fondos permitidos:

- Blanco estudio `#FFFFFF` o bruma de taller `#ECEFF4`, sin patrones, para los activos base.
- Fotografías sólo cuando exista un área uniforme y el logo conserve separación clara.
- Bandas oscuras de grafito (`#1B1A1D`, `#22252B`) y superficies del tema oscuro sólo con el activo inverso oficial (`Mundo3D_Isologotipo_Inverso.svg` o `Mundo3D_Isologotipo_Inverso.png`); nunca simularlo con CSS ni filtros.

## 2.4. Uso correcto e incorrecto

Correcto: elegir la variante según el espacio; mantener proporción y color; respetar las medidas orientativas y el espacio de seguridad; usar los activos oficiales de `docs/diseno/imagenes/` o sus derivaciones SVG fieles en `frontend/public/img/brand/`.

Incorrecto: estirar, recortar, recolorear, agregar sombra o contorno, reconstruir el wordmark con otra fuente, usar naranja como acento de marca o logotipo (no confundir con el riel técnico de proceso detallado en §3), o volver al globo tipo telecom.

\newpage

## 3. Paleta cromática

El acento de marca es el azul fijo `#2F6BFF`, acompañado por una base neutra de estudio blanco, bruma de taller y bandas de grafito. Las fotos del catálogo llevan el color de las piezas; el azul es marca y acción, no relleno de cards.

| Rol             | Nombre      |       Hex | Uso principal                               |
| --------------- | ----------- | --------: | ------------------------------------------- |
| Tinta           | Ink         | `#15171C` | “Mundo”, títulos, texto principal           |
| Apagado         | Muted       | `#4C5464` | Texto secundario y metadatos                |
| Línea           | Line        | `#D8DDE6` | Divisores y bordes                          |
| Fondo           | Canvas      | `#FFFFFF` | Fondo base y tarjetas                       |
| Bruma           | Mist        | `#ECEFF4` | Bandas de taller, filtros y fichas técnicas |
| Grafito portada | Cover       | `#1B1A1D` | Banda oscura principal                      |
| Grafito taller  | Graphite    | `#22252B` | Bandas oscuras de materiales y refuerzo     |
| Acento          | Blue        | `#2F6BFF` | Isotipo, “3D” y acento de marca             |
| Acento acción   | Blue strong | `#2A62EE` | Botones principales y tarjeta de encargos   |
| Enlace          | Blue link   | `#1D52D9` | Enlaces de texto accesibles sobre claro     |
| Acento suave    | Blue soft   | `#DCE7FF` | Resaltes y fondos secundarios suaves        |

Los cuatro acentos técnicos de material (`PLA`, `Resina`, `PETG` y `Flex`) y el riel de proceso de taller (`#E0702C`) son codificación funcional de catálogo y proceso documentada en `DESIGN.md`; no son acento de marca ni relleno de tarjetas. No reintroducir naranja ni crimson PICO-8 como acento de marca.

## 3.1. Contraste

Ratios sRGB WCAG. Texto normal: `4.5:1`. Texto grande o gráfico esencial: `3:1`.

| Frente / fondo             |     Ratio | Norma                                       |
| -------------------------- | --------: | ------------------------------------------- |
| Tinta `#15171C` / Fondo    | `17.93:1` | Texto normal                                |
| Tinta `#15171C` / Bruma    | `15.56:1` | Texto normal                                |
| Apagado `#4C5464` / Fondo  |  `7.61:1` | Texto normal                                |
| Apagado `#4C5464` / Bruma  |  `6.60:1` | Texto normal                                |
| Blanco / Azul `#2F6BFF`    |  `4.50:1` | Texto en acento                             |
| Blanco / Acción `#2A62EE`  |  `5.15:1` | Texto en botón principal                    |
| Enlace `#1D52D9` / Fondo   |  `6.44:1` | Enlaces sobre claro                         |
| Blanco / Grafito `#22252B` | `15.36:1` | Texto sobre banda oscura                    |
| Línea `#D8DDE6` / Fondo    |  `1.36:1` | Sólo borde; nunca texto ni control esencial |

El color nunca es la única señal de estado.

## 3.2. Marcas externas

Los colores de redes o servicios externos valen sólo en su icono o acción identificable. No amplían esta paleta.

## 3.3. Modo oscuro

El producto adopta una base de grafito oscuro (`#14161B` fondo, `#1D2027` superficie; tokens completos en `DESIGN.md`) como tema oscuro aprobado para la interfaz. Los tokens oscuros no redefinen la paleta de marca base. Cuando el isologotipo aparezca sobre una superficie oscura, usar `Mundo3D_Isologotipo_Inverso.svg` o `Mundo3D_Isologotipo_Inverso.png`; no recolorear el activo base.

\newpage

## 4. Tipografía

**Chivo** es la tipografía oficial de marca y producto (fuente variable autoalojada bajo licencia SIL OFL 1.1, pesos `400–900`).

| Rol     | Tamaño mínimo |      Peso | Interlineado |
| ------- | ------------: | --------: | -----------: |
| Display |       `36 px` |     `900` |       `1.10` |
| H1      |       `32 px` |     `900` |       `1.15` |
| H2      |       `24 px` |     `900` |       `1.20` |
| H3      |       `18 px` |     `700` |       `1.25` |
| Body    |       `16 px` | `400–500` |       `1.50` |
| Label   |       `14 px` | `500–700` |       `1.40` |
| Caption |       `12 px` | `400–500` |       `1.40` |

Los valores numéricos (precios, dimensiones, cantidades y plazos de producción) usan `font-variant-numeric: tabular-nums`. No usar Press Start 2P ni VT323 en piezas de marca. Carga esperada: archivos WOFF2 autoalojados con `font-display: swap` y fallbacks `system-ui, sans-serif`.

## 5. Fotografía e ilustración

La fotografía debe mostrar las piezas reales del catálogo.

- Usar las imágenes del repositorio (`frontend/public/img/products/`), no stock ni escenas inventadas.
- Luz de taller creíble; no recortar la pieza hasta que parezca un render genérico.
- No usar Mario, Batman u otras franquicias como _skin_ de la marca: son el inventario, no el isotipo.
- No fabricar clientes, testimonios ni fotos de “envíos felices”.
- Las ilustraciones decorativas aprobadas (`frontend/public/images/login-workshop.webp` en el acceso de escritorio y los tres retratos ilustrados simples de demo `frontend/public/img/users/demo-buyer.webp`, `demo-staff.webp` y `demo-admin.webp`) son recursos decorativos de interfaz o demostración y nunca representan clientes reales.

## 6. Iconografía

Lucide es la dirección de iconos de interfaz.

- Vectoriales, `16`, `20` o `24 px`, trazo consistente en el mismo nivel.
- Los pictogramas de material se muestran en línea `1:1` junto al nombre del material, sin cajas de fondo teñidas.
- Etiqueta accesible cuando no hay texto visible.
- No emoji como chrome. No iconos pixel art.

## 7. Voz y tono

La voz es rioplatense, de _vos_, clara y sin inflar. Información concreta y una acción siguiente cuando exista.

| Contexto | Regla                                     | Ejemplo                                                                                                           |
| -------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| CTA      | Verbo y resultado                         | “Ver el catálogo”                                                                                                 |
| Encargo  | No simular cotización automática ni cobro | “Encargos” (`/encargos`) registra una solicitud real para revisión del taller, sin presupuesto ni pago automático |
| Error    | Problema y cómo seguir                    | “No se pudo cargar. Verificá la conexión e intentá de nuevo.”                                                     |
| Vacío    | Estado verdadero                          | “Todavía no hay piezas en el catálogo.”                                                                           |

Prohibido: “Calidad premium garantizada”, “Envío en tiempo récord”, “Soporte 24/7” u otra promesa no verificable.

\newpage

## 8. Accesibilidad de marca

- WCAG AA: `4.5:1` texto normal, `3:1` texto grande y gráfico esencial.
- No comunicar estado sólo con color.
- Foco de teclado visible. Área mínima `44 x 44 px`.
- Logo a inicio: nombre accesible “Mundo 3D — Inicio”. No repetir “logo de” en el alt.

## 9. Gobernanza

| Campo              | Valor                                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Versión            | `0.2`                                                                                                                             |
| Fecha              | Diciembre 2026                                                                                                                    |
| Estado             | Identidad visual "Tienda de taller" aprobada; cinco activos PNG normativos y tres derivaciones vectoriales SVG para web y favicon |
| Fuente principal   | `docs/diseno/manual-identidad.md`                                                                                                 |
| Traducción técnica | `DESIGN.md`                                                                                                                       |

## 9.1. Jerarquía de autoridad

1. Este manual define la identidad.
2. `DESIGN.md` traduce estas normas a criterios técnicos y registra deuda.
3. Los cinco activos PNG normativos de `docs/diseno/imagenes/` y las tres derivaciones vectoriales SVG fieles de `frontend/public/img/brand/` materializan los logos y variantes aprobados.
4. El código prueba qué está implementado; no redefine la marca.

> Nota: `design/taller-maker-styleguide.html` pertenece a la versión `0.1` y queda superado por esta revisión.

## 9.2. Proceso de cambio

Un cambio normativo requiere revisión de marca. Un cambio técnico subordinado se registra en `DESIGN.md`. No presentar trabajo futuro como implementado.

## 10. Recursos y límites

| Recurso             | Documentación (normativo)                              | Frontend                                                                                                    |
| ------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Isologotipo         | `docs/diseno/imagenes/Mundo3D_Isologotipo.png`         | `frontend/public/img/brand/Mundo3D_Isologotipo.svg` (`Mundo3D_Isologotipo.png` de respaldo)                 |
| Isologotipo inverso | `docs/diseno/imagenes/Mundo3D_Isologotipo_Inverso.png` | `frontend/public/img/brand/Mundo3D_Isologotipo_Inverso.svg` (`Mundo3D_Isologotipo_Inverso.png` de respaldo) |
| Logotipo            | `docs/diseno/imagenes/Mundo3D_Logotipo.png`            | `frontend/public/img/brand/Mundo3D_Logotipo.png`                                                            |
| Imagotipo           | `docs/diseno/imagenes/Mundo3D_Imagotipo.png`           | `frontend/public/img/brand/Mundo3D_Imagotipo.png`                                                           |
| Isotipo             | `docs/diseno/imagenes/Mundo3D_Isotipo.png`             | `frontend/public/img/brand/Mundo3D_Isotipo.svg` (`Mundo3D_Isotipo.png` de respaldo)                         |
| Favicon             | —                                                      | `frontend/public/img/brand/Mundo3D_Isotipo.svg`; `Mundo3D_Favicon.png`; `frontend/public/favicon.ico`       |

Este manual no cubre componentes, breakpoints ni estados interactivos. Consultar `DESIGN.md`.
