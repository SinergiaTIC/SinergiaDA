import { Component, EventEmitter, Input, OnInit, Output } from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { GroupService, UserService } from "@eda/services/service.index";
import { SharedModule } from "@eda/shared/shared.module";
import { MultiSelectModule } from "primeng/multiselect";
import { EdaDialog2Component } from "@eda/shared/components/shared-components.index";
import { DashboardPage } from "../../pages/dashboard/dashboard.page";

const SEPARATOR = '::';
const ALL_COLUMNS = '*';

interface ReadGrantEntry {
  users: any[];
  groups: any[];
  tables: string[];
  columns: string[];
}

@Component({
  selector: 'app-dashboard-read-grant',
  standalone: true,
  imports: [CommonModule, SharedModule, FormsModule, MultiSelectModule, EdaDialog2Component],
  templateUrl: './dashboard-read-grant.modal.html',
  styleUrls: ['./dashboard-read-grant.modal.css'],
})

export class DashboardReadGrantModal implements OnInit {
  @Output() close: EventEmitter<any> = new EventEmitter<any>();
  @Output() apply: EventEmitter<any> = new EventEmitter<any>();
  @Input() dashboard: DashboardPage;

  public users: any[] = [];
  public groups: any[] = [];
  public tables: any[] = [];
  public columns: any[] = [];

  public entries: ReadGrantEntry[] = [];
  public draft: ReadGrantEntry = this.emptyEntry();

  constructor(private userService: UserService, private groupService: GroupService) { }

  ngOnInit(): void {
    this.userService.getUsers().subscribe(
      res => this.users = res.map(user => ({ label: user.name, value: user._id })),
      err => console.log(err)
    );
    this.groupService.getGroups().subscribe(
      res => this.groups = res.map(group => ({ label: group.name, value: group._id })),
      err => console.log(err)
    );

    const modelTables = this.dashboard.dataSource?.model?.tables || [];
    this.tables = modelTables.map((table: any) => ({
      label: table.display_name?.default || table.table_name,
      value: table.table_name,
    }));
    this.columns = modelTables.flatMap((table: any) =>
      (table.columns || []).map((col: any) => ({
        label: `${table.display_name?.default || table.table_name} · ${col.display_name?.default || col.column_name}`,
        value: `${table.table_name}${SEPARATOR}${col.column_name}`,
      }))
    );

    this.loadGrants(this.dashboard.dashboard.config?.sdaReadGrant);
  }

  private loadGrants(grants: any) {
    const list = Array.isArray(grants) ? grants : (grants ? [grants] : []);
    this.entries = list.map((grant: any) => ({
      users: grant?.users || [],
      groups: grant?.groups || [],
      tables: (grant?.tables || []).filter((t: any) => t.columns?.includes(ALL_COLUMNS)).map((t: any) => t.table),
      columns: (grant?.tables || []).flatMap((t: any) =>
        (t.columns || []).filter((c: string) => c !== ALL_COLUMNS).map((c: string) => `${t.table}${SEPARATOR}${c}`)
      ),
    }));
  }

  private emptyEntry(): ReadGrantEntry {
    return { users: [], groups: [], tables: [], columns: [] };
  }

  /** Moves the draft selection into the list of added entries. */
  public addEntry(): void {
    if (!this.isComplete(this.draft)) return;
    this.entries.push(this.draft);
    this.draft = this.emptyEntry();
  }

  public canAdd(): boolean {
    return this.isComplete(this.draft);
  }

  public labelsOf(options: any[], values: string[]): string {
    return values.map(value => options.find(option => option.value === value)?.label || value).join(', ');
  }

  public removeEntry(index: number): void {
    this.entries.splice(index, 1);
  }

  /** Sets, as full tables, the tables used by the report panels. */
  public selectReportTables(entry: ReadGrantEntry = this.draft): void {
    const used = new Set<string>();
    const knownTables = new Set<string>(this.tables.map((t: any) => t.value));
    (this.dashboard.dashboard.config?.panel || []).forEach((panel: any) => {
      const query = panel.content?.query?.query || {};
      (query.fields || []).forEach((field: any) => {
        if (field.table_id) used.add(String(field.table_id).split('.')[0]);
      });
      (query.filters || []).forEach((filter: any) => {
        if (filter.filter_table) used.add(String(filter.filter_table).split('.')[0]);
      });
      // SQL panels: there are no table fields; model tables appearing in the SQL are detected.
      if (typeof query.SQLexpression === 'string') {
        knownTables.forEach(table => {
          const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`, 'i').test(query.SQLexpression)) {
            used.add(table);
          }
        });
      }
    });
    entry.tables = Array.from(used);
  }

  public buildGrant() {
    return this.entries
      .map(entry => {
        const tables = new Map<string, string[]>();
        entry.tables.forEach(table => tables.set(table, [ALL_COLUMNS]));
        entry.columns.forEach(value => {
          const [table, column] = value.split(SEPARATOR);
          if (tables.get(table)?.[0] === ALL_COLUMNS) return;
          tables.set(table, [...(tables.get(table) || []), column]);
        });
        return {
          users: entry.users,
          groups: entry.groups,
          tables: Array.from(tables.entries()).map(([table, columns]) => ({ table, columns })),
        };
      });
  }

  public onApply(): void {
    this.apply.emit(this.buildGrant());
  }

  public onClose(): void {
    this.close.emit();
  }

  public disableApply(): boolean {
    return false;
  }

  /** An entry applies only when it has someone to grant to and at least one table or column. */
  private isComplete(entry: ReadGrantEntry): boolean {
    return (entry.users.length > 0 || entry.groups.length > 0) && (entry.tables.length > 0 || entry.columns.length > 0);
  }
}
