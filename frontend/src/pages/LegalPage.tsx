import React from 'react';
import { GlobalHeader } from '../components/chrome/GlobalHeader';
import { GlobalFooter } from '../components/chrome/GlobalFooter';

const LegalShell: React.FC<{ title: string; updated: string; children: React.ReactNode }> = ({
  title,
  updated,
  children,
}) => (
  <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
    <GlobalHeader variant="public" />
    <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-12 sm:py-16">
      <h1 className="font-display text-3xl font-semibold text-[var(--text-primary)] sm:text-4xl">
        {title}
      </h1>
      <p className="mt-2 font-mono text-xs text-[var(--text-muted)]">
        Última actualización: {updated}
      </p>
      <div className="mt-8 space-y-6 text-sm leading-relaxed text-[var(--text-secondary)]">
        {children}
      </div>
    </main>
    <GlobalFooter />
  </div>
);

export const TermsPage: React.FC = () => (
  <LegalShell title="Términos y Condiciones" updated="2026-12-31">
    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        1. Naturaleza del servicio
      </h2>
      <p>
        Cuadria es una plataforma independiente creada para facilitar la exploración y generación
        de horarios universitarios. No estamos afiliados, patrocinados ni respaldados oficialmente
        por la Universidad Nacional Autónoma de México (UNAM).
      </p>
    </section>

    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        2. Prohibición de bots, automatización y scraping
      </h2>
      <p>
        Queda estrictamente prohibido utilizar bots, scripts, rastreadores o cualquier programa
        automatizado para acceder, interactuar o extraer información de la plataforma, así como
        intentar realizar scraping, descarga masiva o ingeniería inversa sobre los datos y paquetes
        cifrados del servicio.
      </p>
    </section>

    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        3. Propiedad intelectual, confidencialidad de los datos SQL y paquetes
      </h2>
      <p>
        Los datos académicos base pertenecen a las instituciones públicas correspondientes. Sin
        embargo, toda la información, métricas, índices, análisis, registros e insights generados
        en nuestras bases de datos SQL, así como los paquetes cifrados y compilados generados a
        partir de ellos, son <strong>confidenciales y están protegidos por derechos de autor
        (copyright) con todos los derechos reservados</strong>.
      </p>
      <p>
        Dicha información y sus paquetes quedan <strong>excluidos</strong> de la licencia del código
        fuente: únicamente el titular y los usuarios autenticados —mediante un uso normal,
        individual, no automatizado y no masivo dentro de Cuadria— pueden acceder a ella. Queda
        estrictamente prohibido copiar, redistribuir, republicar o utilizar esos datos y paquetes en
        cualquier otro lugar, plataforma o proyecto.
      </p>
    </section>

    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        4. Licencia del código fuente
      </h2>
      <p>
        Con excepción de los datos generados en SQL y sus paquetes descritos en el punto anterior,
        todo el código fuente propio de la plataforma (tanto frontend como backend) se rige por la
        licencia{' '}
        <a
          href="https://polyformproject.org/licenses/noncommercial/1.0.0"
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-[var(--border-hairline)] underline-offset-2 hover:text-[var(--text-primary)]"
        >
          PolyForm Noncommercial License 1.0.0
        </a>
        . Queda prohibido cualquier uso comercial sin autorización previa y por escrito del titular.
      </p>
    </section>

    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        5. Exactitud de horarios y uso de Cuadrix
      </h2>
      <p>
        Los horarios y cupos son informativos y pueden cambiar en los sistemas oficiales de cada
        facultad; verifica siempre tu inscripción en los portales institucionales. El asistente de
        IA Cuadrix ofrece respuestas orientativas con una cuota diaria de 20 consultas por cuenta
        (reinicio a medianoche hora CDMX) y nos reservamos el derecho de limitar cuentas ante uso
        abusivo o automatizado.
      </p>
    </section>

    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        6. Reseñas de la comunidad
      </h2>
      <p>
        Las reseñas publicadas en Cuadria deben ser respetuosas y basarse en experiencia académica
        real. Podemos moderar o retirar contenido ofensivo, falso o difamatorio.
      </p>
    </section>
  </LegalShell>
);

export const PrivacyPage: React.FC = () => (
  <LegalShell title="Aviso de Privacidad" updated="2026-12-31">
    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        1. Resumen claro (en palabras simples)
      </h2>
      <p>
        En cumplimiento con la LFPDPPP en México, te explicamos de forma directa qué datos
        recopilamos y para qué los usamos. Solo guardamos lo mínimo necesario para que tu cuenta
        funcione, sincronices tus horarios y podamos mejorar el asistente de IA.
      </p>
    </section>

    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        2. Qué guardamos de tu cuenta
      </h2>
      <p>
        Al iniciar sesión con Google, guardamos en nuestra base de datos únicamente tu{' '}
        <strong>identificador único de Google</strong> (<code className="font-mono text-xs">sub</code>),
        tu <strong>correo electrónico</strong>, la fecha de tu primer ingreso y la fecha de tu último
        acceso. <strong>No guardamos tu nombre de perfil</strong> ni contraseñas en nuestros
        servidores.
      </p>
      <p>
        Usamos estos datos exclusivamente para identificarte, saber cuántos usuarios únicos y
        activos utilizan la plataforma, aplicar tu cuota diaria de Cuadrix y evitar abusos.
      </p>
    </section>

    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        3. Sincronización de tus horarios y preferencias
      </h2>
      <p>
        Tu facultad, materias seleccionadas, filtros, horarios guardados, listas, historial y
        conversaciones de Cuadrix se guardan comprimidos en un documento de Cloud Firestore
        asociado a tu ID de Google para que no los pierdas al cambiar de dispositivo.
      </p>
    </section>

    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        4. Consultas al asistente de IA (Cuadrix)
      </h2>
      <p>
        Cuando usas Cuadrix, registramos el texto de tu pregunta, la sección desde la que escribes,
        métricas técnicas de respuesta (modelo, tokens, latencia y puntaje de búsqueda) y tu voto
        opcional (útil / poco útil). Esto sirve únicamente para detectar fallas y mejorar las
        respuestas del asistente. Por seguridad, evita escribir datos personales sensibles en el
        chat.
      </p>
    </section>

    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        5. Medición del sitio (Google Analytics 4) y uso local
      </h2>
      <p>
        Usamos Google Analytics 4 para conocer estadísticas generales de visitas y secciones más
        usadas. Nunca enviamos tu correo ni tu nombre a Google Analytics (cualquier identificador de
        sesión se envía como un hash irreversible). Además, tu navegador guarda datos cifrados y
        preferencias en <code className="font-mono text-xs">IndexedDB</code> y{' '}
        <code className="font-mono text-xs">localStorage</code> para que la app funcione rápido y
        sin conexión.
      </p>
    </section>

    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        6. Retención y borrado automático tras 2 años de inactividad
      </h2>
      <p>
        Conservamos tu información mientras uses la plataforma. Si una cuenta permanece inactiva
        durante más de <strong>2 años</strong> desde su último inicio de sesión, su registro,
        consultas de chat y contadores de cuota se eliminan de forma automática y permanente.
      </p>
    </section>

    <section className="space-y-2">
      <h2 className="font-display text-xl font-medium text-[var(--text-primary)]">
        7. Anonimato en reseñas
      </h2>
      <p>
        Las reseñas que envías sobre profesores se muestran de forma anónima; tu correo nunca se
        publica junto a tus comentarios.
      </p>
    </section>
  </LegalShell>
);
