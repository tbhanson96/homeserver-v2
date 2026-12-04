import { afterNextRender, Injector, NgZone, Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { UiStateActions } from '@actions/ui-state.actions';
import { UiStateSelectors } from '@selectors/ui-state.selectors';
import { EbooksService } from '@services/ebooks.service';
import { EbookData } from '@api/models';
import { UploadDialogComponent } from '../upload-dialog/upload-dialog.component';
import { Observable, Subscription } from 'rxjs';
import { UploadType } from '../upload-dialog/upload-type';
import { DeleteDialogComponent } from '../delete-dialog/delete-dialog.component';
import { MatDialog } from '@angular/material/dialog';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MatTabGroup } from '@angular/material/tabs';
import { StatusService } from '@services/status.service';
import { FormControl } from '@angular/forms';
import { debounceTime, distinctUntilChanged, finalize } from 'rxjs/operators';
import {
  animate,
  query,
  stagger,
  style,
  transition,
  trigger,
} from '@angular/animations';

type Library = 'books' | 'newspapers';

@Component({
    selector: 'app-ebooks',
    templateUrl: './ebooks.component.html',
    styleUrls: ['./ebooks.component.scss'],
    animations: [
        trigger('panelMotion', [
            transition(':enter', [
                style({ opacity: 0, transform: 'translateY(14px)' }),
                animate('320ms ease-out', style({ opacity: 1, transform: 'translateY(0)' })),
            ]),
        ]),
        trigger('collectionMotion', [
            transition(':enter', [
                query('.ebook-card', [
                    style({ opacity: 0, transform: 'translateY(10px)' }),
                    stagger(36, [
                        animate('240ms ease-out', style({ opacity: 1, transform: 'translateY(0)' })),
                    ]),
                ], { optional: true }),
            ]),
        ]),
    ],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class EbooksComponent implements OnInit, OnDestroy {

  private destroyed = false;
  private selectedTab = 0;
  private pendingOperations = 0;
  private searchBusy = false;
  private readonly readyCovers = new WeakSet<EbookData>();
  private readonly loading = {
    books: { pending: true, rendered: false, revision: 0, request: undefined as Subscription | undefined, error: false },
    newspapers: { pending: true, rendered: false, revision: 0, request: undefined as Subscription | undefined, error: false },
  };

  get libraryLoading() { return this.loading.books.pending; }
  get newspaperLoading() { return this.loading.newspapers.pending; }
  get libraryError() { return this.loading.books.error; }
  get newspaperError() { return this.loading.newspapers.error; }

  ebooks: EbookData[] = [];
  filteredEbooks: EbookData[] = [];
  newspapers: EbookData[] = [];
  filteredNewspapers: EbookData[] = [];
  activeReaderBook: EbookData | null = null;
  useDarkMode = false;
  subscriptions: Subscription[] = [];
  readonly librarySearchControl = new FormControl('', { nonNullable: true });
  readonly newspaperSearchControl = new FormControl('', { nonNullable: true });
  @ViewChild('tabBar') tabs: MatTabGroup;
  @ViewChild('librarySearchInput') librarySearchInput?: ElementRef<HTMLInputElement>;
  @ViewChild('newspaperSearchInput') newspaperSearchInput?: ElementRef<HTMLInputElement>;
  @ViewChild('readerPanel') readerPanel?: ElementRef<HTMLElement>;

  public get librarySearchQuery() {
    return this.librarySearchControl.value.trim();
  }

  public get newspaperSearchQuery() {
    return this.newspaperSearchControl.value.trim();
  }

  constructor(
    private injector: Injector,
    private zone: NgZone,
    private uiActions: UiStateActions,
    private uiSelectors: UiStateSelectors,
    private ebooksService: EbooksService,
    private dialog: MatDialog,
    private snackbar: MatSnackBar,
    private status: StatusService,
    ) { }

  ngOnInit() {
    this.uiActions.setCurrentApp('Ebooks');
    this.subscriptions = [
      this.uiSelectors.getUseDarkMode().subscribe(useDarkMode => {
        this.useDarkMode = useDarkMode;
      }),
      this.librarySearchControl.valueChanges.pipe(
        debounceTime(120),
        distinctUntilChanged(),
      ).subscribe(() => this.applyLibrarySearch()),
      this.newspaperSearchControl.valueChanges.pipe(
        debounceTime(120),
        distinctUntilChanged(),
      ).subscribe(() => this.applyNewspaperSearch()),
    ];
    this.updateEbooks();
    this.updateNewspapers();
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.subscriptions.forEach(s => s.unsubscribe());
    this.loading.books.request?.unsubscribe();
    this.loading.newspapers.request?.unsubscribe();
    this.uiActions.setAppBusy(false);
  }

  public onUploadClick() {
    const dialogRef = this.dialog.open(UploadDialogComponent, { data: UploadType.Ebooks });
    dialogRef.afterClosed().subscribe(result => {
      if (this.destroyed) { return; }
      if (result instanceof Observable) {
        this.pendingOperations++;
        this.updateBusy();
        this.subscriptions.push(result.pipe(finalize(() => {
          this.pendingOperations--;
          this.updateBusy();
        })).subscribe({
          next: () => {
            this.updateEbooks();
          },
          error: () => {
            this.updateBusy();
          },
        }));
      }
    });
  }

  public onDeleteEbook(file: EbookData) {
    const dialogRef = this.dialog.open(DeleteDialogComponent, { data: { service: UploadType.Ebooks, file }});
    dialogRef.afterClosed().subscribe(result => {
      if (this.destroyed) { return; }
      if (result instanceof Observable) {
        this.pendingOperations++;
        this.updateBusy();
        this.subscriptions.push(result.pipe(finalize(() => {
          this.pendingOperations--;
          this.updateBusy();
        })).subscribe({
          next: () => {
            const libraryName = file.library === 'newspapers' ? 'newspaper' : 'ebook';
            this.snackbar.open(`Successfully removed ${libraryName} from library: ${file.name}`, 'Close');
            if (file.library === 'newspapers') {
              this.updateNewspapers();
            } else {
              this.updateEbooks();
            }
          },
          error: () => {
            this.updateBusy();
            throw new Error(`Failed to remove ebook from library: ${file.name}`);
          },
        }));
      }
    });
  }

  public onResendToKindle(file: EbookData, sendToTori = false) {
    this.ebooksService.sendToKindle(file, sendToTori).subscribe({
      next: () => {
        this.snackbar.open(`Successfully sent to Kindle: ${file.name}`, 'Close');
      },
    });
  }

  public onDownload() {
    this.tabs.selectedIndex = 0;
    this.updateEbooks();
  }

  public canReadInBrowser(ebook: EbookData) {
    return !!ebook.filePath?.toLowerCase().endsWith('.epub');
  }

  public openReader(ebook: EbookData) {
    if (!this.canReadInBrowser(ebook)) {
      return;
    }
    this.activeReaderBook = ebook;
    setTimeout(() => {
      this.readerPanel?.nativeElement.scrollIntoView({
        behavior: 'auto',
        block: 'start',
      });
    }, 50);
  }

  public closeReader() {
    this.activeReaderBook = null;
  }

  public clearLibrarySearch() {
    this.librarySearchControl.setValue('');
    this.focusLibrarySearch();
  }

  public clearNewspaperSearch() {
    this.newspaperSearchControl.setValue('');
    this.focusNewspaperSearch();
  }

  public focusLibrarySearch() {
    queueMicrotask(() => this.librarySearchInput?.nativeElement.focus());
  }

  public focusNewspaperSearch() {
    queueMicrotask(() => this.newspaperSearchInput?.nativeElement.focus());
  }

  onTabChange(index: number) {
    this.selectedTab = index;
    if (index < 2) {
      this.afterCollectionRender(index === 0 ? 'books' : 'newspapers');
    } else {
      this.updateBusy();
    }
  }

  onSearchBusy(busy: boolean) {
    this.searchBusy = busy;
    this.updateBusy();
  }

  onCoverSettled(book: EbookData) {
    this.readyCovers.add(book);
    this.afterCollectionRender(book.library);
  }

  private updateBusy() {
    if (this.destroyed) { return; }
    const library = this.selectedTab === 0 ? 'books' : this.selectedTab === 1 ? 'newspapers' : null;
    const state = library && this.loading[library];
    const books = library === 'books' ? this.filteredEbooks : this.filteredNewspapers;
    this.uiActions.setAppBusy(this.pendingOperations > 0 || (this.selectedTab === 2 && this.searchBusy) || !!state && (
      state.pending || !state.rendered || books.some(book => !this.readyCovers.has(book))
    ));
  }

  private afterCollectionRender(library: Library) {
    const state = this.loading[library];
    const revision = ++state.revision;
    state.rendered = false;
    this.updateBusy();
    afterNextRender(() => {
      // Publish completion after the current render tick, inside Angular.
      queueMicrotask(() => {
        if (!this.destroyed && state.revision === revision) {
          state.rendered = true;
          this.zone.run(() => this.updateBusy());
        }
      });
    }, { injector: this.injector });
  }

  private updateEbooks() { this.updateCollection('books'); }
  private updateNewspapers() { this.updateCollection('newspapers'); }

  private updateCollection(library: Library) {
    const state = this.loading[library];
    state.request?.unsubscribe();
    state.pending = true;
    state.error = false;
    this.updateBusy();
    const request = library === 'books' ? this.ebooksService.getEbooks() : this.ebooksService.getNewspapers();
    state.request = request.subscribe({
      next: books => {
        if (library === 'books') {
          this.ebooks = books;
          this.applyLibrarySearch();
        } else {
          this.newspapers = books;
          this.applyNewspaperSearch();
        }
      },
      error: () => {
        state.pending = false;
        state.error = true;
        if (library === 'books') {
          this.ebooks = [];
          this.applyLibrarySearch();
        } else {
          this.newspapers = [];
          this.applyNewspaperSearch();
        }
        this.snackbar.open(`Could not load ${library === 'books' ? 'ebooks' : 'newspapers'}. Please try again.`, 'Close');
      },
      complete: () => {
        state.pending = false;
        this.afterCollectionRender(library);
      },
    });
  }

  private applyLibrarySearch() {
    this.filteredEbooks = this.filterCollection(this.ebooks, this.librarySearchQuery);
    this.afterCollectionRender('books');
  }

  private applyNewspaperSearch() {
    this.filteredNewspapers = this.filterCollection(this.newspapers, this.newspaperSearchQuery);
    this.afterCollectionRender('newspapers');
  }

  private filterCollection(collection: EbookData[], searchQuery: string) {
    const query = searchQuery.toLowerCase();
    const matches = (ebook: EbookData) =>
      !query ||
      ebook.name.toLowerCase().includes(query) ||
      ebook.author.toLowerCase().includes(query) ||
      (ebook.description || '').toLowerCase().includes(query);
    return collection.filter(matches);
  }

  @HostListener('document:keydown', ['$event'])
  onGlobalKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    const isTypingTarget = !!target && (
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.isContentEditable
    );

    if (event.key === '/' && !isTypingTarget) {
      if (this.tabs.selectedIndex === 0) {
        event.preventDefault();
        this.focusLibrarySearch();
      } else if (this.tabs.selectedIndex === 1) {
        event.preventDefault();
        this.focusNewspaperSearch();
      }
    }

    if (event.key === 'Escape' && isTypingTarget) {
      if (this.tabs.selectedIndex === 0 && this.librarySearchQuery) {
        this.clearLibrarySearch();
      } else if (this.tabs.selectedIndex === 1 && this.newspaperSearchQuery) {
        this.clearNewspaperSearch();
      }
    }

    if (event.key === 'Escape' && !isTypingTarget && this.activeReaderBook) {
      event.preventDefault();
      this.closeReader();
    }
  }
}
