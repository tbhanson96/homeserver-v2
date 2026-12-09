import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { NavigationEnd, provideRouter, Router, RouterModule } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { BehaviorSubject, filter, firstValueFrom, of, Subject } from 'rxjs';
import { FilesComponent } from './files.component';
import { MaterialModule } from '../../../material.module';
import { FilesService } from '@services/files.service';
import { UiStateActions } from '@actions/ui-state.actions';
import { UiStateSelectors } from '@selectors/ui-state.selectors';
import { MatSnackBar } from '@angular/material/snack-bar';
import { FileData } from '@api/models';

const folder = (name: string, link = '/' + name): FileData => ({
  name, link, type: 'dir', permissions: '', size: '', timestamp: '',
});

describe('Files navigation', () => {
  let harness: RouterTestingHarness;
  let component: FilesComponent;
  let currentDirectory: string;
  let busy: boolean;
  let getDirectory: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const homeFiles = [folder('Documents')];
    const documentFiles = [folder('Projects', '/Documents/Projects')];
    getDirectory = vi.fn((path: string) => of(path === '/' ? homeFiles : documentFiles));
    await TestBed.configureTestingModule({
      declarations: [FilesComponent],
      imports: [MaterialModule, ReactiveFormsModule, RouterModule],
      providers: [
        provideRouter([{ path: 'home/files', children: [{ path: '**', component: FilesComponent }] }]),
        provideLocationMocks(), provideNoopAnimations(),
        { provide: FilesService, useValue: { getDirectory } },
        { provide: UiStateActions, useValue: {
          setCurrentApp: vi.fn(), setAppBusy: (value: boolean) => busy = value,
          setCurrentFilesDirectory: (path: string) => currentDirectory = path,
        } },
        { provide: UiStateSelectors, useValue: { getShowHiddenFiles: () => new BehaviorSubject(false) } },
      ],
    }).compileComponents();
    TestBed.inject(Router).setUpLocationChangeListener();
    harness = await RouterTestingHarness.create();
    component = await harness.navigateByUrl('/home/files', FilesComponent);
  });

  function chips(): HTMLElement[] {
    return Array.from(harness.routeNativeElement!.querySelectorAll('.file-nav .mat-mdc-chip'));
  }

  function expectDirectory(path: string, label: string) {
    harness.detectChanges();
    expect(TestBed.inject(Router).url).toBe('/home/files' + (path === '/' ? '' : '/' + path));
    expect(currentDirectory).toBe(path);
    expect(component.reqPath.join('/') || '/').toBe(path);
    expect(component.directoryLabel).toBe(label);
    const selected = chips().filter(chip => chip.classList.contains('mat-mdc-chip-selected') || chip.classList.contains('mat-mdc-chip-highlighted'));
    expect(selected.map(chip => chip.textContent!.replace(/\s/g, ''))).toEqual([label === 'Home' ? 'folderHome' : label]);
  }

  async function clickChip(index: number) {
    const chip = chips()[index];
    (chip.querySelector('button') || chip).click();
    await harness.fixture.whenStable();
    harness.detectChanges();
  }

  it('copies a bounded share URL and reports clipboard success', async () => {
    const share = { url: 'https://files.timbhanson.com/api/file-shares/download?token=test', expiresAt: '2026-12-10T00:00:00Z' };
    const service = TestBed.inject(FilesService);
    service.createShare = vi.fn(() => of(share));
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const open = vi.spyOn(TestBed.inject(MatSnackBar), 'open');
    component.onShareFile({ ...folder('hello'), type: 'txt' });
    await Promise.resolve();
    expect(service.createShare).toHaveBeenCalledWith('/hello', 86400);
    expect(writeText).toHaveBeenCalledWith(share.url);
    expect(open).toHaveBeenCalledWith(expect.stringContaining('Link copied.'), 'Close');
    component.onShareFile(folder('Documents'));
    expect(service.createShare).toHaveBeenCalledTimes(1);
  });

  it('offers a selectable link if clipboard access fails', async () => {
    const share = { url: 'https://files.timbhanson.com/example', expiresAt: '2026-12-10T00:00:00Z' };
    TestBed.inject(FilesService).createShare = vi.fn(() => of(share));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(() => Promise.reject()) } });
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue(null);
    component.onShareFile({ ...folder('hello'), type: 'txt' }, 604800);
    await Promise.resolve();
    expect(prompt).toHaveBeenCalledWith(expect.stringContaining('Copy share link.'), share.url);
    prompt.mockRestore();
  });

  it('keeps Home → Documents → Home → Documents in sync', async () => {
    for (let visit = 0; visit < 2; visit++) {
      harness.routeNativeElement!.querySelector<HTMLElement>('.file-card')!.click();
      await harness.fixture.whenStable();
      expectDirectory('Documents', 'Documents');
      expect(component.files.map(file => file.name)).toEqual(['Projects']);
      await clickChip(0);
      expectDirectory('/', 'Home');
      expect(component.files.map(file => file.name)).toEqual(['Documents']);
    }
  });

  it('keeps Home and Documents synchronized through clicks and repeated current-chip clicks', async () => {
    expectDirectory('/', 'Home');
    await clickChip(0);
    expectDirectory('/', 'Home');
    harness.routeNativeElement!.querySelector<HTMLElement>('.file-card')!.click();
    await harness.fixture.whenStable();
    expectDirectory('Documents', 'Documents');
    await clickChip(1);
    expectDirectory('Documents', 'Documents');
    await clickChip(0);
    expectDirectory('/', 'Home');
  });

  it('synchronizes nested breadcrumbs and browser back/forward', async () => {
    await harness.navigateByUrl('/home/files/Documents', FilesComponent);
    await harness.navigateByUrl('/home/files/Documents/Projects', FilesComponent);
    await clickChip(1);
    expectDirectory('Documents', 'Documents');
    const location = TestBed.inject(Location);
    let navigated = firstValueFrom(TestBed.inject(Router).events.pipe(filter(event => event instanceof NavigationEnd)));
    location.back();
    await navigated;
    await harness.fixture.whenStable();
    expectDirectory('Documents/Projects', 'Projects');
    navigated = firstValueFrom(TestBed.inject(Router).events.pipe(filter(event => event instanceof NavigationEnd)));
    location.forward();
    await navigated;
    await harness.fixture.whenStable();
    expectDirectory('Documents', 'Documents');
  });

  it('links repeated folder names by position and preserves literal URL characters', async () => {
    await harness.navigateByUrl('/home/files/Documents/Documents/100%25%20%23%3F', FilesComponent);
    expect(component.reqPath).toEqual(['Documents', 'Documents', '100% #?']);
    expect(currentDirectory).toBe('Documents/Documents/100% #?');
    await clickChip(2);
    expectDirectory('Documents/Documents', 'Documents');
    expect(component.reqPath).toEqual(['Documents', 'Documents']);
    component.navigateToFileUrl(folder('100% #?', '/Documents/100% #?'));
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/home/files/Documents/100%25%20%23%3F');
    expect(component.reqPath).toEqual(['Documents', '100% #?']);
    expect(currentDirectory).toBe('Documents/100% #?');
    expect(chips()[chips().length - 1].getAttribute('aria-current')).toBe('page');
  });

  it('ignores an old directory response after navigation and cancels requests on destroy', async () => {
    const home = new Subject<FileData[]>();
    const documents = new Subject<FileData[]>();
    getDirectory.mockImplementation((path: string) => path === '/' ? home : documents);
    await harness.navigateByUrl('/home/files/Documents', FilesComponent);
    await harness.navigateByUrl('/home/files', FilesComponent);
    expect(component.files).toEqual([]);
    expect(busy).toBe(true);
    expect(documents.observed).toBe(false);
    documents.next([folder('Stale while loading')]);
    expect(component.files).toEqual([]);
    expect(busy).toBe(true);
    home.next([folder('Home result')]);
    documents.next([folder('Stale result')]);
    expectDirectory('/', 'Home');
    expect(component.files.map(file => file.name)).toEqual(['Home result']);
    expect(busy).toBe(false);
    harness.fixture.destroy();
    expect(home.observed).toBe(false);
  });
});
