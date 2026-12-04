import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { BehaviorSubject, EMPTY, Subject } from 'rxjs';
import { EbooksComponent } from './ebooks.component';
import { LazyImgComponent } from '../lazy-img/lazy-img.component';
import { MaterialModule } from '../../../material.module';
import { UiStateActions } from '@actions/ui-state.actions';
import { UiStateSelectors } from '@selectors/ui-state.selectors';
import { EbooksService } from '@services/ebooks.service';
import { StatusService } from '@services/status.service';
import { EbookData } from '@api/models';

const book = (id: number, library: 'books' | 'newspapers' = 'books'): EbookData => ({
  id, library, name: `Book ${id}`, author: 'Author', description: '', length: '',
  coverPath: `/cover-${id}.png`, filePath: `/book-${id}.epub`,
});

describe('Books loading through rendering', () => {
  let fixture: ComponentFixture<EbooksComponent>;
  let books: Subject<EbookData[]>;
  let newspapers: Subject<EbookData[]>;
  let service: { getEbooks: ReturnType<typeof vi.fn>; getNewspapers: ReturnType<typeof vi.fn> };
  let busy: boolean;

  beforeEach(async () => {
    books = new Subject();
    newspapers = new Subject();
    service = { getEbooks: vi.fn(() => books), getNewspapers: vi.fn(() => newspapers) };
    await TestBed.configureTestingModule({
      declarations: [EbooksComponent, LazyImgComponent],
      imports: [MaterialModule, ReactiveFormsModule],
      providers: [provideNoopAnimations(),
        { provide: UiStateActions, useValue: { setCurrentApp: vi.fn(), setAppBusy: (value: boolean) => busy = value } },
        { provide: UiStateSelectors, useValue: { getUseDarkMode: () => new BehaviorSubject(false) } },
        { provide: EbooksService, useValue: service },
        { provide: StatusService, useValue: {} },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    }).compileComponents();
    fixture = TestBed.createComponent(EbooksComponent);
    fixture.detectChanges();
    await render();
  });

  async function render() {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function coverLoaded(index: number) {
    fixture.nativeElement.querySelectorAll('app-lazy-img img')[index].dispatchEvent(new Event('load'));
    await render();
  }

  it('does not let fast newspapers hide the bar before delayed ebook metadata arrives', async () => {
    newspapers.next([]); newspapers.complete();
    await render();
    expect(busy).toBe(true);
    books.next([book(1), book(2)]); books.complete();
    await render();
    expect(fixture.nativeElement.querySelectorAll('.ebook-card').length).toBe(2);
    expect(busy).toBe(true);
    await coverLoaded(0);
    expect(busy).toBe(true);
    await coverLoaded(1);
    expect(busy).toBe(false);
  });

  it('keeps the bar active until the displayed cover finishes asynchronous decoding', async () => {
    books.next([book(1)]); books.complete();
    await render();
    let finishDecode!: () => void;
    const image = fixture.nativeElement.querySelector('app-lazy-img img');
    image.decode = () => new Promise<void>(resolve => finishDecode = resolve);
    image.dispatchEvent(new Event('load'));
    await render();
    expect(busy).toBe(true);
    expect(image.classList.contains('hidden')).toBe(true);
    finishDecode();
    await render();
    expect(image.classList.contains('hidden')).toBe(false);
    expect(busy).toBe(false);
  });

  it('tracks the selected view without waiting for a hidden collection', async () => {
    books.next([]); books.complete();
    await render();
    expect(busy).toBe(false);
    fixture.componentInstance.tabs.selectedIndex = 1;
    await render();
    expect(busy).toBe(true);
    newspapers.next([book(3, 'newspapers')]); newspapers.complete();
    await render();
    expect(busy).toBe(true);
    await coverLoaded(0);
    expect(busy).toBe(false);
  });

  it('settles empty and error views after rendering, without showing an empty state during loading', async () => {
    expect(fixture.nativeElement.textContent).not.toContain('No ebooks yet');
    books.error(new Error('metadata unavailable'));
    await render();
    expect(busy).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('Could not load ebooks');
    expect(fixture.nativeElement.textContent).not.toContain('No ebooks yet');
    service.getEbooks.mockReturnValue(EMPTY);
    fixture.componentInstance.onDownload();
    await render();
    expect(busy).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('No ebooks yet');
  });

  it('waits for fallback covers and settles even when the fallback also fails', async () => {
    books.next([book(1)]); books.complete();
    await render();
    const image = fixture.nativeElement.querySelector('app-lazy-img img');
    image.dispatchEvent(new Event('error'));
    await render();
    expect(busy).toBe(true);
    expect(image.getAttribute('src')).toBe('assets/book.png');
    image.dispatchEvent(new Event('error'));
    await render();
    expect(busy).toBe(false);
  });

  it('cancels superseded requests and ignores their results and errors', async () => {
    const latest = new Subject<EbookData[]>();
    service.getEbooks.mockReturnValue(latest);
    fixture.componentInstance.onDownload();
    expect(books.observed).toBe(false);
    books.next([book(99)]);
    books.error(new Error('obsolete request'));
    latest.next([book(2)]); latest.complete();
    await render();
    expect(fixture.nativeElement.textContent).toContain('Book 2');
    expect(fixture.nativeElement.textContent).not.toContain('Book 99');
    expect(busy).toBe(true);
    await coverLoaded(0);
    expect(busy).toBe(false);
  });

  it('recomputes pending covers for filtering without waiting on removed books or getting stuck on cached covers', async () => {
    books.next([book(1), book(2)]); books.complete();
    await render();
    await coverLoaded(0);
    fixture.componentInstance.librarySearchControl.setValue('Book 1');
    await new Promise(resolve => setTimeout(resolve, 150));
    await render();
    expect(busy).toBe(false);
    fixture.componentInstance.librarySearchControl.setValue('Book 2');
    await new Promise(resolve => setTimeout(resolve, 150));
    await render();
    expect(busy).toBe(true);
    await coverLoaded(0);
    expect(busy).toBe(false);
  });

  it('keeps Search loading independent of hidden collection completion and restores pending Library loading', async () => {
    fixture.componentInstance.onTabChange(2);
    fixture.componentInstance.onSearchBusy(true);
    newspapers.next([]); newspapers.complete();
    await render();
    expect(busy).toBe(true);
    fixture.componentInstance.onTabChange(0);
    await render();
    fixture.componentInstance.onSearchBusy(false);
    expect(busy).toBe(true);
    books.next([]); books.complete();
    await render();
    expect(busy).toBe(false);
  });

  it('cancels pending work and clears the bar when leaving Books', async () => {
    fixture.destroy();
    expect(books.observed).toBe(false);
    expect(newspapers.observed).toBe(false);
    expect(busy).toBe(false);
  });
});
