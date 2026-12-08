export interface PickerConfig {
  oauthToken: string;
  origin: string;
  mimeTypes: string[];
}

export function resolvePickerOrigin(loc?: Pick<Location, 'origin' | 'ancestorOrigins'>): string {
  const target = loc ?? (typeof window !== 'undefined' ? window.location : { origin: 'http://localhost:3000', ancestorOrigins: [] as unknown as DOMStringList });
  const ancestor = target.ancestorOrigins?.[0];
  if (ancestor) {
    return ancestor;
  }
  return target.origin ?? 'http://localhost:3000';
}

export function buildPickerConfig(accessToken: string, origin: string): PickerConfig {
  return {
    oauthToken: accessToken,
    origin,
    mimeTypes: ['application/vnd.google-apps.spreadsheet'],
  };
}

export interface GooglePickerDocument {
  id: string;
  name: string;
  url: string;
}

interface WindowWithGapi {
  gapi?: {
    load: (api: string, cb: () => void) => void;
  };
  google?: {
    picker?: {
      DocsView: new (mime: string) => unknown;
      Action: { PICKED: string };
      PickerBuilder: new () => {
        setOAuthToken(t: string): unknown;
        setOrigin(o: string): unknown;
        addView(v: unknown): unknown;
        setCallback(cb: (data: unknown) => void): unknown;
        build(): { setVisible(v: boolean): void };
      };
    };
  };
}

export async function openGoogleSpreadsheetPicker(
  accessToken: string,
  onPick: (doc: GooglePickerDocument) => void,
  loc?: Pick<Location, 'origin' | 'ancestorOrigins'>,
): Promise<void> {
  const origin = resolvePickerOrigin(loc);
  const config = buildPickerConfig(accessToken, origin);

  const win = (typeof window !== 'undefined' ? window : {}) as WindowWithGapi;
  if (!win.gapi) {
    throw new Error('GOOGLE_PICKER_GAPI_NOT_LOADED');
  }

  return new Promise((resolve, reject) => {
    win.gapi!.load('picker', () => {
      try {
        const pickerNamespace = win.google?.picker;
        if (!pickerNamespace) {
          throw new Error('GOOGLE_PICKER_NAMESPACE_MISSING');
        }
        const pickerBuilder = new pickerNamespace.PickerBuilder();
        const docsView = new pickerNamespace.DocsView('application/vnd.google-apps.spreadsheet');

        const builder = pickerBuilder as unknown as {
          setOAuthToken(t: string): {
            setOrigin(o: string): {
              addView(v: unknown): {
                setCallback(cb: (data: unknown) => void): {
                  build(): { setVisible(v: boolean): void };
                };
              };
            };
          };
        };

        builder
          .setOAuthToken(config.oauthToken)
          .setOrigin(config.origin)
          .addView(docsView)
          .setCallback((raw: unknown) => {
            const data = raw as { action?: string; docs?: Array<{ id: string; name: string; url: string }> };
            if (data.action === 'picked' && data.docs?.[0]) {
              const doc = data.docs[0];
              onPick({ id: doc.id, name: doc.name, url: doc.url });
              resolve();
            }
          })
          .build()
          .setVisible(true);
      } catch (err: unknown) {
        reject(err);
      }
    });
  });
}
